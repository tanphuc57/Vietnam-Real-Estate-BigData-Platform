# VN PropTech AI Platform — Định Giá & Sàn Giao Dịch BĐS 63 Tỉnh/Thành

Hệ thống Full-Stack tích hợp Big Data & Trí tuệ nhân tạo hỗ trợ định giá bất động sản theo thời gian thực trên 63 tỉnh/thành phố Việt Nam, lọc bất động sản phù hợp ngân sách và giao dịch trực tuyến phân quyền (**Customer**, **Seller**, **Admin**).

## Kiến trúc hệ thống
- **Data & Machine Learning (`notebooks/`, `models/`):** Tinh lọc 2,92 triệu bản ghi sạch từ dữ liệu đa nguồn toàn quốc; huấn luyện mô hình **Top-3 Weighted Ensemble** (Random Forest, Tabular ResNet, Entity-Embedding MLP) kết hợp mã hóa phân cấp 4 tầng.
- **AI Service (`ai_service/`):** REST API Python FastAPI (`/metadata`, `/predict`, `/health`) chạy tại cổng `8000`.
- **Backend & Database (`backend/`):** Node.js (Express) kết nối PostgreSQL 16 (`5432`), xác thực JWT, phân quyền RBAC 3 vai trò và quản lý giao dịch chốt căn tại cổng `5000`.
- **Frontend (`frontend/`):** Giao diện React + Vite + Tailwind CSS chạy tại cổng `5173`.
- **DevOps (`docker-compose.yml`, `.github/workflows/ci-cd.yml`):** Đóng gói 4 container qua Docker Compose và tự động kiểm thử qua GitHub Actions.

## Khởi chạy nhanh bằng Docker
```bash
docker compose up --build -d
```
- Giao diện Web: `http://localhost:5173`
- Tài liệu API AI Service: `http://localhost:8000/docs`