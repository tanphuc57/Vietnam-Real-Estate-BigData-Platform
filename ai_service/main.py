import os
import joblib
import numpy as np
import pandas as pd
import lightgbm as lgb
import torch
import torch.nn as nn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

app = FastAPI(title="Vietnam Real Estate Top-3 Ensemble AI Service")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ARTIFACT_PATH = os.getenv("ARTIFACT_PATH", os.path.join(BASE_DIR, "data", "ml_splits", "ml_artifacts.joblib"))
ENS_PATH = os.getenv("ENS_PATH", os.path.join(BASE_DIR, "models", "top3_weighted_ensemble.joblib"))
DL_PREP_PATH = os.getenv("DL_PREP_PATH", os.path.join(BASE_DIR, "models", "05_dl_prep.joblib"))
MODELS_DIR = os.getenv("MODELS_DIR", os.path.join(BASE_DIR, "models"))


# ==================== EXACT DEEP LEARNING ARCHITECTURES FROM TRAINING NOTEBOOKS ====================
class PeriodicNumEmbedding(nn.Module):
    """Must remain identical to the implementation in notebooks 12 and 13."""

    def __init__(self, n_num, n_freq=8, sigma=0.5):
        super().__init__()
        self.freqs = nn.Parameter(torch.randn(n_num, n_freq) * sigma)

    def forward(self, x_num):
        v = 2.0 * np.pi * x_num.unsqueeze(-1) * self.freqs.unsqueeze(0)
        periodic = torch.cat([torch.sin(v), torch.cos(v)], dim=-1).flatten(1)
        return torch.cat([x_num, periodic], dim=1)


class GatedResidualMLP(nn.Module):
    """Exact architecture used to create models/05_dl_mlp.pt."""

    def __init__(self, num_features, emb_dims, n_freq=8):
        super().__init__()
        self.num_enc = PeriodicNumEmbedding(num_features, n_freq=n_freq)
        self.embeddings = nn.ModuleList(
            [nn.Embedding(n_cat, dim) for n_cat, dim in emb_dims]
        )
        self.emb_drop = nn.Dropout(0.10)

        in_dim = num_features * (1 + 2 * n_freq) + sum(d for _, d in emb_dims)
        self.in_proj = nn.Sequential(
            nn.Linear(in_dim, 512),
            nn.LayerNorm(512),
            nn.SiLU(),
        )
        self.gate_block = nn.Sequential(
            nn.Linear(512, 512 * 2),
            nn.GLU(dim=-1),
            nn.Dropout(0.20),
        )
        self.head = nn.Sequential(
            nn.LayerNorm(512),
            nn.Linear(512, 256),
            nn.SiLU(),
            nn.Dropout(0.15),
            nn.Linear(256, 128),
            nn.SiLU(),
            nn.Linear(128, 1),
        )

    def forward(self, x_num, x_cat):
        num_h = self.num_enc(x_num)
        embs = self.emb_drop(
            torch.cat(
                [emb(x_cat[:, i]) for i, emb in enumerate(self.embeddings)],
                dim=1,
            )
        )
        h = self.in_proj(torch.cat([num_h, embs], dim=1))
        h = h + self.gate_block(h)
        return self.head(h).squeeze(1)


class ResNetBlockV2(nn.Module):
    """Exact residual block used to create models/06_dl_resnet.pt."""

    def __init__(self, dim, dropout=0.20):
        super().__init__()
        self.block = nn.Sequential(
            nn.LayerNorm(dim),
            nn.SiLU(),
            nn.Dropout(dropout),
            nn.Linear(dim, dim),
            nn.LayerNorm(dim),
            nn.SiLU(),
            nn.Dropout(dropout),
            nn.Linear(dim, dim),
        )
        self.se = nn.Sequential(
            nn.Linear(dim, dim // 4),
            nn.SiLU(),
            nn.Linear(dim // 4, dim),
            nn.Sigmoid(),
        )

    def forward(self, x):
        h = self.block(x)
        return x + h * self.se(h)


class TabularResNetV2(nn.Module):
    """Exact architecture used to create models/06_dl_resnet.pt."""

    def __init__(self, num_features, emb_dims, hidden_dim=384, n_blocks=3, n_freq=8):
        super().__init__()
        self.num_enc = PeriodicNumEmbedding(num_features, n_freq=n_freq)
        self.embeddings = nn.ModuleList(
            [nn.Embedding(n_cat, dim) for n_cat, dim in emb_dims]
        )
        self.emb_drop = nn.Dropout(0.10)

        in_dim = num_features * (1 + 2 * n_freq) + sum(d for _, d in emb_dims)
        self.input_layer = nn.Linear(in_dim, hidden_dim)
        self.blocks = nn.ModuleList(
            [ResNetBlockV2(hidden_dim, dropout=0.20) for _ in range(n_blocks)]
        )
        self.head = nn.Sequential(
            nn.LayerNorm(hidden_dim),
            nn.SiLU(),
            nn.Linear(hidden_dim, 1),
        )

    def forward(self, x_num, x_cat):
        num_h = self.num_enc(x_num)
        embs = self.emb_drop(
            torch.cat(
                [emb(x_cat[:, i]) for i, emb in enumerate(self.embeddings)],
                dim=1,
            )
        )
        h = self.input_layer(torch.cat([num_h, embs], dim=1))
        for blk in self.blocks:
            h = blk(h)
        return self.head(h).squeeze(1)


# Load preprocessing artifacts and the Top-3 ensemble configuration.
artifacts = joblib.load(ARTIFACT_PATH)
ens_cfg = joblib.load(ENS_PATH)
dl_prep = joblib.load(DL_PREP_PATH) if os.path.exists(DL_PREP_PATH) else None

loaded_models = {}
lgb_prep = None

# The Top-3 list and its weights must stay aligned. Do not silently degrade
# to a partial ensemble when one of the configured models fails to load.
top3_keys = ens_cfg.get("top3_keys")
if not isinstance(top3_keys, (list, tuple)) or not top3_keys:
    raise ValueError("Ensemble config has an empty or invalid 'top3_keys'.")
if len(set(top3_keys)) != len(top3_keys):
    raise ValueError(f"Duplicate model names in top3_keys: {top3_keys}")

for weight_name in ("w_common", "w_rare"):
    if weight_name not in ens_cfg:
        raise KeyError(f"Missing '{weight_name}' in ensemble config.")
    weights = np.asarray(ens_cfg[weight_name], dtype="float64").reshape(-1)
    if len(weights) != len(top3_keys):
        raise ValueError(
            f"'{weight_name}' has {len(weights)} weights but top3_keys has "
            f"{len(top3_keys)} models."
        )
    if not np.all(np.isfinite(weights)) or np.any(weights < 0) or weights.sum() <= 0:
        raise ValueError(f"Invalid values in ensemble weights '{weight_name}'.")

DL_CAT_COLS = [
    "hinh_thuc",
    "tinh_thanh",
    "quan_huyen",
    "phuong_xa",
    "ten_du_an",
    "loai_bds",
]
uses_dl_models = any(str(k).startswith("dl_") for k in top3_keys)
if uses_dl_models:
    if dl_prep is None:
        raise FileNotFoundError(
            f"Deep Learning models are configured in Top-3, but preprocessing "
            f"artifact was not found: {DL_PREP_PATH}"
        )
    missing_prep_keys = [
        key for key in ("scaler", "num_cols", "cat_maps") if key not in dl_prep
    ]
    if missing_prep_keys:
        raise KeyError(
            f"Deep Learning preprocessing artifact is missing keys: {missing_prep_keys}"
        )
    missing_cat_maps = [
        col for col in DL_CAT_COLS if col not in dl_prep["cat_maps"]
    ]
    if missing_cat_maps:
        raise KeyError(
            f"Deep Learning preprocessing artifact is missing category maps: {missing_cat_maps}"
        )

for k in top3_keys:
    try:
        if k == "lightgbm":
            lgb_path = os.path.join(MODELS_DIR, "08_lightgbm_model.txt")
            lgb_prep_path = os.path.join(MODELS_DIR, "08_lightgbm_prep.joblib")
            if not os.path.isfile(lgb_path) or not os.path.isfile(lgb_prep_path):
                raise FileNotFoundError("LightGBM model or preprocessing file is missing.")
            loaded_models[k] = lgb.Booster(model_file=lgb_path)
            lgb_prep = joblib.load(lgb_prep_path)

        elif k == "xgboost":
            import xgboost as xgb
            model_path = os.path.join(MODELS_DIR, "09_xgboost_model.ubj")
            m = xgb.XGBRegressor()
            m.load_model(model_path)
            loaded_models[k] = m

        elif k == "catboost":
            from catboost import CatBoostRegressor
            model_path = os.path.join(MODELS_DIR, "04_catboost_model.cbm")
            m = CatBoostRegressor()
            m.load_model(model_path)
            loaded_models[k] = m

        elif k == "rf":
            model_path = os.path.join(MODELS_DIR, "03_random_forest_model.pkl")
            loaded_models[k] = joblib.load(model_path)

        elif k == "ridge":
            model_path = os.path.join(MODELS_DIR, "02_ridge_model.pkl")
            loaded_models[k] = joblib.load(model_path)

        elif k == "dl_mlp":
            model_path = os.path.join(MODELS_DIR, "05_dl_mlp.pt")
            ckpt = torch.load(model_path, map_location="cpu", weights_only=False)
            m = GatedResidualMLP(
                num_features=ckpt["num_features"],
                emb_dims=ckpt["emb_dims"],
                n_freq=ckpt.get("n_freq", 8),
            )
            if len(dl_prep["num_cols"]) != int(ckpt["num_features"]):
                raise ValueError(
                    f"MLP expects {ckpt['num_features']} numeric features, but "
                    f"dl_prep provides {len(dl_prep['num_cols'])}."
                )
            if len(ckpt["emb_dims"]) != len(DL_CAT_COLS):
                raise ValueError(
                    f"MLP checkpoint expects {len(ckpt['emb_dims'])} categorical "
                    f"features, but inference provides {len(DL_CAT_COLS)}."
                )
            m.load_state_dict(ckpt["state_dict"], strict=True)
            m.eval()
            loaded_models[k] = m

        elif k == "dl_resnet":
            model_path = os.path.join(MODELS_DIR, "06_dl_resnet.pt")
            ckpt = torch.load(model_path, map_location="cpu", weights_only=False)
            m = TabularResNetV2(
                num_features=ckpt["num_features"],
                emb_dims=ckpt["emb_dims"],
                hidden_dim=ckpt.get("hidden_dim", 384),
                n_blocks=ckpt.get("n_blocks", 3),
                n_freq=ckpt.get("n_freq", 8),
            )
            if len(dl_prep["num_cols"]) != int(ckpt["num_features"]):
                raise ValueError(
                    f"ResNet expects {ckpt['num_features']} numeric features, but "
                    f"dl_prep provides {len(dl_prep['num_cols'])}."
                )
            if len(ckpt["emb_dims"]) != len(DL_CAT_COLS):
                raise ValueError(
                    f"ResNet checkpoint expects {len(ckpt['emb_dims'])} categorical "
                    f"features, but inference provides {len(DL_CAT_COLS)}."
                )
            m.load_state_dict(ckpt["state_dict"], strict=True)
            m.eval()
            loaded_models[k] = m

        else:
            raise ValueError(f"Unsupported model key in Top-3 ensemble: {k!r}")

    except Exception as exc:
        raise RuntimeError(
            f"Failed to load configured Top-3 model {k!r} from {MODELS_DIR}: {exc}"
        ) from exc

missing_models = [k for k in top3_keys if k not in loaded_models]
if missing_models:
    raise RuntimeError(f"Top-3 ensemble is incomplete. Missing models: {missing_models}")

print(
    "[AI] Loaded all configured Top-3 models successfully: "
    + ", ".join(loaded_models.keys())
)


# TrÃ­ch xuáº¥t danh má»¥c Tá»‰nh/ThÃ nh, Quáº­n/Huyá»‡n, PhÆ°á»ng/XÃ£
tables = artifacts["hierarchy_tables"]["levels"]

lvl2_idx = tables[1][2].index
lvl3_idx = tables[2][2].index

PROVINCES = sorted(
    lvl2_idx.get_level_values("tinh_thanh").unique().tolist()
)

PROP_TYPES = sorted(
    lvl2_idx.get_level_values("loai_bds").unique().tolist()
)

# Quáº­n/Huyá»‡n theo Tá»‰nh/ThÃ nh
_dist_df = pd.DataFrame({
    "tinh": lvl3_idx.get_level_values("tinh_thanh"),
    "quan": lvl3_idx.get_level_values("quan_huyen"),
}).drop_duplicates()

DISTRICTS_BY_PROV = (
    _dist_df.groupby("tinh")["quan"]
    .apply(lambda s: sorted(s.dropna().unique().tolist()))
    .to_dict()
)

# PhÆ°á»ng/XÃ£ theo Tá»‰nh/ThÃ nh vÃ  Quáº­n/Huyá»‡n
lvl4_cols, _, lvl4_series = tables[3]
ward_df = lvl4_series.index.to_frame(index=False)

WARDS_BY_DISTRICT = {}
WARDS_BY_PROVINCE = {}
WARD_TO_DISTRICT = {}
required_cols = ["tinh_thanh", "quan_huyen", "phuong_xa"]
if all(col in ward_df.columns for col in required_cols):
    ward_df = ward_df[required_cols].dropna().copy()
    ward_df["tinh_thanh"] = ward_df["tinh_thanh"].astype(str).str.strip()
    ward_df["quan_huyen"] = ward_df["quan_huyen"].astype(str).str.strip()
    ward_df["phuong_xa"] = ward_df["phuong_xa"].astype(str).str.strip()

    invalid_vals = {"", "nan", "None", "Kh\u00f4ng r\u00f5", "Kh\u00f4ng x\u00e1c \u0111\u1ecbnh"}
    ward_df = ward_df[
        ~ward_df["tinh_thanh"].isin(invalid_vals)
        & ~ward_df["quan_huyen"].isin(invalid_vals)
        & ~ward_df["phuong_xa"].isin(invalid_vals)
    ]

    for (province, district), group in ward_df.groupby(["tinh_thanh", "quan_huyen"]):
        wards = sorted(group["phuong_xa"].unique().tolist())
        if wards:
            WARDS_BY_DISTRICT.setdefault(province, {})[district] = wards

    for province, group in ward_df.groupby("tinh_thanh"):
        WARDS_BY_PROVINCE[province] = sorted(group["phuong_xa"].unique().tolist())

    for (province, ward), group in ward_df.groupby(["tinh_thanh", "phuong_xa"]):
        top_dist = group["quan_huyen"].value_counts().index[0]
        WARD_TO_DISTRICT[(province, ward)] = top_dist

class PropertyInput(BaseModel):
    hinh_thuc: str = "Mua b\u00e1n"
    tinh_thanh: str = "H\u00e0 N\u1ed9i"
    quan_huyen: str = "C\u1ea7u Gi\u1ea5y"
    phuong_xa: str = "Kh\u00f4ng r\u00f5"
    ten_du_an: str = "Kh\u00f4ng c\u00f3 d\u1ef1 \u00e1n"
    loai_bds: str = "Nh\u00e0 ri\u00eang"
    dien_tich: float = 55.0
    so_tang: float = 0.0
    so_pn: float = 0.0
    so_vs: float = 0.0


@app.get("/health")
def health():
    return {
        "status": "ok",
        "top3_configured": ens_cfg.get("top3_labels", []),
        "active_models": list(loaded_models.keys()),
        "total_provinces": len(PROVINCES),
    }



@app.get("/metadata")
def metadata():
    return {
        "provinces": PROVINCES,
        "property_types": PROP_TYPES,
        "districts_by_province": DISTRICTS_BY_PROV,
        "wards_by_district": WARDS_BY_DISTRICT,
        "wards_by_province": WARDS_BY_PROVINCE,
    }


@app.post("/predict")
def predict_price(item: PropertyInput):
    area = max(float(item.dien_tich), 5.0)
    prov_clean = item.tinh_thanh.strip() or "H\u00e0 N\u1ed9i"
    ward_clean = item.phuong_xa.strip() or "Kh\u00f4ng r\u00f5"
    dist_clean = item.quan_huyen.strip()
    if (prov_clean, ward_clean) in WARD_TO_DISTRICT:
        dist_clean = WARD_TO_DISTRICT[(prov_clean, ward_clean)]
    elif not dist_clean:
        dist_clean = "Kh\u00f4ng r\u00f5"

    row = {
        "hinh_thuc": item.hinh_thuc.strip() or "Mua b\u00e1n",
        "tinh_thanh": prov_clean,
        "quan_huyen": dist_clean,
        "phuong_xa": ward_clean,
        "ten_du_an": item.ten_du_an.strip() or "Kh\u00f4ng c\u00f3 d\u1ef1 \u00e1n",
        "loai_bds": item.loai_bds.strip() or "Nh\u00e0 ri\u00eang",
        "dien_tich": area,
        "so_tang": float(item.so_tang) if item.so_tang and item.so_tang > 0 else np.nan,
        "so_pn": float(item.so_pn) if item.so_pn and item.so_pn > 0 else np.nan,
        "so_vs": float(item.so_vs) if item.so_vs and item.so_vs > 0 else np.nan,
    }
    df_q = pd.DataFrame([row])
    df_q["log_dien_tich"] = np.log1p(df_q["dien_tich"]).astype("float32")

    # Äiá»n khuyáº¿t trung vá»‹ theo phÃ¢n khÃºc tá»« ml_artifacts
    for col in ["so_tang", "so_pn", "so_vs"]:
        mapped = df_q.set_index(["hinh_thuc", "loai_bds"]).index.map(artifacts["grp_medians"][col])
        df_q[col] = (
            df_q[col]
            .fillna(pd.Series(mapped, index=df_q.index))
            .fillna(artifacts["global_num_medians"][col])
            .astype("float32")
        )

    # MÃ£ hÃ³a má»¥c tiÃªu phÃ¢n cáº¥p 4 táº§ng & ghi nháº­n táº§ng khá»›p sÃ¢u nháº¥t
    tables = artifacts["hierarchy_tables"]
    parent_pred = pd.Series(tables["global_mean"], index=df_q.index, dtype="float32")
    matched_level = "C\u1ea5p 1 (To\u00e0n qu\u1ed1c theo H\u00ecnh th\u1ee9c)"
    level_names = [
        "C\u1ea5p 1 (To\u00e0n qu\u1ed1c theo H\u00ecnh th\u1ee9c)",
        "C\u1ea5p 2 (T\u1ec9nh/Th\u00e0nh + Lo\u1ea1i B\u0110S)",
        "C\u1ea5p 3 (Qu\u1eadn/Huy\u1ec7n + Lo\u1ea1i B\u0110S)",
        "C\u1ea5p 4 (Chi ti\u1ebft Ph\u01b0\u1eddng/X\u00e3 & D\u1ef1 \u00e1n)",
    ]
    for idx_lvl, (cols, col_name, te_series) in enumerate(tables["levels"]):
        mapped = df_q.set_index(cols).index.map(te_series)
        if not pd.isna(mapped[0]):
            matched_level = level_names[idx_lvl]
        cur = pd.Series(mapped, index=df_q.index, dtype="float32").fillna(parent_pred)
        df_q[col_name] = cur
        parent_pred = cur

    num_cols = ["dien_tich", "log_dien_tich", "so_tang", "so_pn", "so_vs"]
    te_cols = ["te_lvl1_ht", "te_lvl2_tinh_loai", "te_lvl3_quan_loai", "te_lvl4_chitiet"]
    cat_cols = DL_CAT_COLS
    features = num_cols + te_cols + cat_cols
    for c in cat_cols:
        df_q[c] = df_q[c].astype(str)

    # XÃ¡c Ä‘á»‹nh ca hiáº¿m Ä‘á»ƒ chá»n bá»™ trá»ng sá»‘ máº«u (w_rare vs w_common)
    is_rare = bool(
        (row["tinh_thanh"] not in ens_cfg["top5_provinces"])
        or ((row["tinh_thanh"], row["quan_huyen"], row["phuong_xa"]) not in ens_cfg["rare_wards"])
        or (row["ten_du_an"] != "Kh\u00f4ng c\u00f3 d\u1ef1 \u00e1n" and (row["tinh_thanh"], row["ten_du_an"]) not in ens_cfg["rare_projects"])
    )
    raw_weights = ens_cfg["w_rare"] if is_rare else ens_cfg["w_common"]

    # Chuáº©n bá»‹ tensor cho mÃ´ hÃ¬nh Deep Learning
    x_num_t, x_cat_t = None, None
    if dl_prep is not None:
        x_num_t = torch.tensor(dl_prep["scaler"].transform(df_q[dl_prep["num_cols"]].values).astype("float32"))
        x_cat_arr = np.zeros((1, len(cat_cols)), dtype="int64")
        for idx, col in enumerate(cat_cols):
            x_cat_arr[:, idx] = df_q[col].map(dl_prep["cat_maps"][col]).fillna(0).astype("int64").values
        x_cat_t = torch.tensor(x_cat_arr)

    active_logs, active_weights, breakdown = [], [], {}
    for idx, k in enumerate(ens_cfg["top3_keys"]):
        mdl = loaded_models.get(k)
        if mdl is None:
            raise RuntimeError(f"Configured Top-3 model {k!r} was not loaded.")
        if k.startswith("dl_"):
            if x_num_t is None or x_cat_t is None:
                raise RuntimeError("Deep Learning preprocessing tensors are unavailable.")
            with torch.inference_mode():
                pred_tensor = mdl(x_num_t, x_cat_t)
                pred_l = float(pred_tensor.detach().cpu().reshape(-1)[0].item())
        elif k == "lightgbm":
            df_lgb = df_q[features].copy()
            for c in cat_cols:
                dtype = pd.CategoricalDtype(categories=lgb_prep["cat_categories"][c])
                df_lgb[c] = df_lgb[c].astype(dtype)
            pred_l = float(mdl.predict(df_lgb)[0])
        else:
            pred_l = float(mdl.predict(df_q[features])[0])

        active_logs.append(pred_l)
        active_weights.append(float(raw_weights[idx]))
        breakdown[k] = round(float(np.clip(np.expm1(pred_l), 1e6, 1e12)) / 1e9, 2)

    if len(active_logs) != len(top3_keys):
        raise RuntimeError(
            f"Expected {len(top3_keys)} Top-3 predictions, received {len(active_logs)}."
        )

    w_arr = np.asarray(active_weights, dtype="float64")
    weight_sum = float(w_arr.sum())
    if not np.isfinite(weight_sum) or weight_sum <= 0:
        raise RuntimeError("The selected ensemble weights have an invalid sum.")
    w_arr = w_arr / weight_sum
    final_log = float(np.dot(active_logs, w_arr))
    pred_vnd = float(np.clip(np.expm1(final_log), 1e6, 1e12))

    return {
        "predicted_vnd": round(pred_vnd, 0),
        "predicted_billion": round(pred_vnd / 1e9, 2),
        "unit_price_million_m2": round((pred_vnd / area) / 1e6, 1),
        "is_rare_segment": is_rare,
        "matched_hierarchy_level": matched_level,
        "top3_breakdown_billion": breakdown,
    }