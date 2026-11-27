import { useState, useEffect } from 'react';
import {
  Building2, Sparkles, Search, PlusCircle, ShieldCheck, LogOut, LogIn,
  MapPin, Maximize2, Layers, BedDouble, Bath, Handshake, Trash2, Users,
  SlidersHorizontal, TrendingUp, AlertCircle, Cpu, Lock, Unlock
} from 'lucide-react';
import { apiRequest, aiRequest, FALLBACK_PROVINCES, FALLBACK_PROP_TYPES } from './api';

export default function App() {
  const [user, setUser] = useState(() => {
    const saved = localStorage.getItem('user');
    return saved ? JSON.parse(saved) : null;
  });
  const [activeTab, setActiveTab] = useState('marketplace');
  const [showAuthModal, setShowAuthModal] = useState(false);

  // Metadata 63 Tỉnh/Thành & Quận/Huyện nạp từ AI Artifacts
  const [meta, setMeta] = useState({
    provinces: FALLBACK_PROVINCES,
    property_types: FALLBACK_PROP_TYPES,
    districts_by_province: {},
    wards_by_province: {},
  });

  // Dữ liệu sàn, giao dịch, quản trị
  const [listings, setListings] = useState([]);
  const [deals, setDeals] = useState([]);
  const [adminUsers, setAdminUsers] = useState([]);
  const [toast, setToast] = useState(null);

  // Bộ lọc AI Smart Filter (Khách hàng)
  const [smartCriteria, setSmartCriteria] = useState({
    hinh_thuc: 'Mua bán',
    tinh_thanh: 'Hà Nội',
    quan_huyen: '',
    phuong_xa: 'Dịch Vọng Hậu',
    ten_du_an: 'Không có dự án',
    loai_bds: 'Nhà riêng',
    dien_tich: 55,
    so_tang: 4,
    so_pn: 3,
    so_vs: 3,
    tolerance_pct: 25,
  });
  const [smartResult, setSmartResult] = useState(null);
  const [loadingAI, setLoadingAI] = useState(false);

  // Form đăng tin chào bán (User Kinh doanh)
  const [newPost, setNewPost] = useState({
    title: '',
    description: '',
    hinh_thuc: 'Mua bán',
    tinh_thanh: 'Hà Nội',
    quan_huyen: '',
    phuong_xa: 'Dịch Vọng',
    ten_du_an: 'Không có dự án',
    loai_bds: 'Nhà riêng',
    dien_tich: 55,
    so_tang: 4,
    so_pn: 3,
    so_vs: 3,
    asking_price_billion: 8.0,
    ai_estimated_billion: null,
  });

  const notify = (msg, type = 'success') => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3800);
  };

  useEffect(() => {
    aiRequest('/metadata')
      .then((d) => {
        if (d?.provinces?.length) {
          setMeta(d);
          const hnWards = d.wards_by_province?.['Hà Nội'] || [];
          if (hnWards.length > 0) {
            const prefSmart = hnWards.find((w) => w.includes('Dịch Vọng Hậu')) || hnWards[0];
            const prefSeller = hnWards.find((w) => w.includes('Dịch Vọng')) || hnWards[0];
            setSmartCriteria((prev) => ({
              ...prev,
              phuong_xa: hnWards.includes(prev.phuong_xa) ? prev.phuong_xa : prefSmart,
            }));
            setNewPost((prev) => ({
              ...prev,
              phuong_xa: hnWards.includes(prev.phuong_xa) ? prev.phuong_xa : prefSeller,
            }));
          }
        }
      })
      .catch((err) => console.error('Metadata load error:', err));
  }, []);

  const loadData = async () => {
    try {
      const listData = await apiRequest(
        `/listings?include_all=${user?.role === 'admin' ? 'true' : 'false'}`
      );
      setListings(listData);

      if (user) {
        const dealData = await apiRequest('/deals');
        setDeals(dealData);
        if (user.role === 'admin') {
          const uData = await apiRequest('/admin/users');
          setAdminUsers(uData);
        }
      }
    } catch (err) {
      console.error(err);
    }
  };

  useEffect(() => {
    loadData();
  }, [user]);

  const handleLogout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    setUser(null);
    setActiveTab('marketplace');
    notify('Đã đăng xuất khỏi hệ thống.');
  };

  // Khách hàng chạy AI dự đoán & lọc các căn nhà khớp ngân sách
  const handleSmartFilter = async (e) => {
    e.preventDefault();
    setLoadingAI(true);
    try {
      const data = await apiRequest('/listings/smart-filter', {
        method: 'POST',
        body: JSON.stringify(smartCriteria),
      });
      setSmartResult(data);
      setListings(data.matched_listings);
      notify(
        `AI định giá ~${data.ai_valuation.predicted_billion} tỷ VNĐ. Tìm thấy ${data.matched_listings.length} căn phù hợp!`
      );
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setLoadingAI(false);
    }
  };

  // Khách hàng chốt nhà
  const handleCloseDeal = async (listing) => {
    if (!user) {
      setShowAuthModal(true);
      return;
    }
    if (user.role !== 'customer') {
      notify('Chỉ tài khoản Khách hàng mới có quyền chốt nhà!', 'error');
      return;
    }
    try {
      await apiRequest('/deals', {
        method: 'POST',
        body: JSON.stringify({
          listing_id: listing.id,
          offered_price_billion: listing.asking_price_billion,
          note: `Khách ${user.full_name} xác nhận chốt căn "${listing.title}"`,
        }),
      });
      notify(`Đã gửi yêu cầu chốt căn "${listing.title}" thành công!`);
      loadData();
    } catch (err) {
      notify(err.message, 'error');
    }
  };

  // User Kinh doanh xin AI gợi ý giá trước khi đăng tin
  const handleSuggestPriceForSeller = async () => {
    setLoadingAI(true);
    try {
      const ai = await apiRequest('/ai/predict', {
        method: 'POST',
        body: JSON.stringify(newPost),
      });
      setNewPost((prev) => ({
        ...prev,
        ai_estimated_billion: ai.predicted_billion,
        asking_price_billion: ai.predicted_billion,
      }));
      notify(`AI gợi ý giá: ${ai.predicted_billion} tỷ VNĐ (~${ai.unit_price_million_m2} triệu/m²)`);
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setLoadingAI(false);
    }
  };

  // User Kinh doanh đăng tin chào bán
  const handleCreateListing = async (e) => {
    e.preventDefault();
    try {
      await apiRequest('/listings', {
        method: 'POST',
        body: JSON.stringify(newPost),
      });
      notify('Đăng tin chào bán bất động sản thành công!');
      setNewPost((prev) => ({ ...prev, title: '', description: '' }));
      setActiveTab('marketplace');
      loadData();
    } catch (err) {
      notify(err.message, 'error');
    }
  };

  // Seller / Admin duyệt đơn chốt nhà
  const handleDealDecision = async (dealId, status) => {
    try {
      await apiRequest(`/deals/${dealId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      notify(status === 'confirmed' ? 'Đã xác nhận chốt giao dịch!' : 'Đã từ chối yêu cầu chốt.');
      loadData();
    } catch (err) {
      notify(err.message, 'error');
    }
  };

  const handleDeleteListing = async (id) => {
    try {
      await apiRequest(`/listings/${id}`, { method: 'DELETE' });
      notify('Đã xóa tin đăng.');
      loadData();
    } catch (err) {
      notify(err.message, 'error');
    }
  };

  const handleAdminUpdateUser = async (id, patch) => {
    try {
      await apiRequest(`/admin/users/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      notify('Đã cập nhật trạng thái/quyền người dùng.');
      loadData();
    } catch (err) {
      notify(err.message, 'error');
    }
  };

  
  const smartWards = meta.wards_by_province?.[smartCriteria.tinh_thanh] || [];
  const sellerWards = meta.wards_by_province?.[newPost.tinh_thanh] || [];

  return (
    <div className="min-h-screen w-full flex flex-col bg-slate-100 text-slate-800">
      {/* ==================== TOP NAVBAR FULL-WIDTH ==================== */}
      <header className="w-full bg-slate-900 text-white shadow-md sticky top-0 z-40">
        <div className="w-full px-6 py-3.5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="bg-blue-600 p-2.5 rounded-xl shadow">
              <Building2 className="w-6 h-6 text-white" />
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight">VN PropTech AI Platform</h1>
              <p className="text-xs text-slate-400">
                Định giá 63 Tỉnh/Thành • Top-3 Ensemble (MdAPE 14.1%) • Giao dịch Trực tuyến
              </p>
            </div>
          </div>

          {/* Menu phân quyền động theo Role */}
          <nav className="flex items-center gap-2 flex-wrap">
            <button
              onClick={() => { setSmartResult(null); loadData(); setActiveTab('marketplace'); }}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition cursor-pointer ${
                activeTab === 'marketplace' ? 'bg-blue-600 text-white' : 'text-slate-300 hover:bg-slate-800'
              }`}
            >
              Sàn BĐS & Lọc AI
            </button>

            {user?.role === 'customer' && (
              <button
                onClick={() => setActiveTab('my-deals')}
                className={`px-4 py-2 rounded-lg text-sm font-medium transition cursor-pointer ${
                  activeTab === 'my-deals' ? 'bg-blue-600 text-white' : 'text-slate-300 hover:bg-slate-800'
                }`}
              >
                Căn đã chốt ({deals.length})
              </button>
            )}

            {(user?.role === 'seller' || user?.role === 'admin') && (
              <>
                <button
                  onClick={() => setActiveTab('post-listing')}
                  className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium transition cursor-pointer ${
                    activeTab === 'post-listing' ? 'bg-emerald-600 text-white' : 'text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  <PlusCircle className="w-4 h-4" /> Đăng chào bán
                </button>
                <button
                  onClick={() => setActiveTab('seller-deals')}
                  className={`px-4 py-2 rounded-lg text-sm font-medium transition cursor-pointer ${
                    activeTab === 'seller-deals' ? 'bg-blue-600 text-white' : 'text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  Khách chốt nhà ({deals.length})
                </button>
              </>
            )}

            {user?.role === 'admin' && (
              <button
                onClick={() => setActiveTab('admin')}
                className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium transition cursor-pointer ${
                  activeTab === 'admin' ? 'bg-amber-600 text-white' : 'text-slate-300 hover:bg-slate-800'
                }`}
              >
                <ShieldCheck className="w-4 h-4" /> Quản trị Admin
              </button>
            )}
          </nav>

          {/* Thông tin User / Nút Login */}
          <div className="flex items-center gap-3">
            {user ? (
              <>
                <div className="text-right hidden sm:block">
                  <p className="text-sm font-semibold">{user.full_name}</p>
                  <span className="text-[11px] uppercase px-2 py-0.5 rounded bg-blue-500/20 text-blue-300 font-semibold">
                    {user.role === 'admin' ? 'Quản trị viên' : user.role === 'seller' ? 'Kinh doanh BĐS' : 'Khách hàng'}
                  </span>
                </div>
                <button
                  onClick={handleLogout}
                  className="flex items-center gap-1.5 bg-slate-800 hover:bg-red-600 px-3.5 py-2 rounded-lg text-sm transition cursor-pointer"
                >
                  <LogOut className="w-4 h-4" /> Thoát
                </button>
              </>
            ) : (
              <button
                onClick={() => setShowAuthModal(true)}
                className="flex items-center gap-1.5 bg-blue-600 hover:bg-blue-500 px-4 py-2 rounded-lg text-sm font-semibold transition cursor-pointer"
              >
                <LogIn className="w-4 h-4" /> Đăng nhập / Đăng ký
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 px-5 py-3 rounded-xl shadow-lg text-white text-sm font-medium flex items-center gap-2 ${
            toast.type === 'error' ? 'bg-red-600' : 'bg-emerald-600'
          }`}
        >
          <AlertCircle className="w-4 h-4" /> {toast.msg}
        </div>
      )}

      {/* ==================== MAIN FULL-SCREEN CONTENT ==================== */}
      <main className="w-full flex-1 px-6 py-6">
        {/* TAB 1: SÀN BẤT ĐỘNG SẢN & BỘ LỌC DỰ ĐOÁN AI */}
        {activeTab === 'marketplace' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 w-full">
            {/* Cột trái (4 cột): Công cụ Định giá AI & Lọc nhà phù hợp */}
            <aside className="lg:col-span-4 bg-white rounded-2xl border border-slate-200 p-5 shadow-sm h-fit">
              <div className="flex items-center gap-2 text-blue-700 font-bold text-base mb-1">
                <Sparkles className="w-5 h-5" /> Định Giá AI & Lọc Căn Phù Hợp
              </div>
              <p className="text-xs text-slate-500 mb-4">
                Nhập thông số ngôi nhà mong muốn — hệ thống AI dự đoán giá chuẩn và tự động lọc các tin chào bán khớp ngân sách.
              </p>

              <form onSubmit={handleSmartFilter} className="space-y-3.5">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-semibold text-slate-600">Tỉnh / Thành phố (63)</label>
                    <select
                      value={smartCriteria.tinh_thanh}
                      onChange={(e) => {
                        const prov = e.target.value;
                        const wards = meta.wards_by_province?.[prov] || [];
                        setSmartCriteria((prev) => ({
                          ...prev,
                          tinh_thanh: prov,
                          quan_huyen: '',
                          phuong_xa: wards[0] || '',
                        }));
                      }}
                      className="w-full mt-1 rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                    >
                      {meta.provinces.map((p) => (
                        <option key={p} value={p}>{p}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-slate-600">Phường / Xã</label>
                    <select
                      value={smartCriteria.phuong_xa}
                      disabled={!smartWards.length}
                      onChange={(e) =>
                        setSmartCriteria((prev) => ({
                          ...prev,
                          phuong_xa: e.target.value,
                        }))
                      }
                      className="w-full mt-1 rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white disabled:bg-slate-100"
                    >
                      <option value="">-- Chọn Phường/Xã --</option>
                      {smartWards.map((w) => (
                        <option key={w} value={w}>{w}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <div>
                    <label className="text-xs font-semibold text-slate-600">Loại bất động sản</label>                    <label className="text-xs font-semibold text-slate-600">Loại bất động sản</label>
                    <select
                      value={smartCriteria.loai_bds}
                      onChange={(e) => setSmartCriteria({ ...smartCriteria, loai_bds: e.target.value })}
                      className="w-full mt-1 rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                    >
                      {meta.property_types.map((t) => (
                        <option key={t} value={t}>{t}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="text-xs font-semibold text-slate-600">Tên dự án (nếu có)</label>
                  <input
                    value={smartCriteria.ten_du_an}
                    onChange={(e) => setSmartCriteria({ ...smartCriteria, ten_du_an: e.target.value })}
                    className="w-full mt-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>

                <div className="grid grid-cols-4 gap-2">
                  <div>
                    <label className="text-xs font-semibold text-slate-600">Diện tích</label>
                    <input
                      type="number"
                      min="8"
                      value={smartCriteria.dien_tich}
                      onChange={(e) => setSmartCriteria({ ...smartCriteria, dien_tich: Number(e.target.value) })}
                      className="w-full mt-1 rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-slate-600">Số tầng</label>
                    <input
                      type="number"
                      min="0"
                      value={smartCriteria.so_tang}
                      onChange={(e) => setSmartCriteria({ ...smartCriteria, so_tang: Number(e.target.value) })}
                      className="w-full mt-1 rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-slate-600">Phòng ngủ</label>
                    <input
                      type="number"
                      min="0"
                      value={smartCriteria.so_pn}
                      onChange={(e) => setSmartCriteria({ ...smartCriteria, so_pn: Number(e.target.value) })}
                      className="w-full mt-1 rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-slate-600">Số WC</label>
                    <input
                      type="number"
                      min="0"
                      value={smartCriteria.so_vs}
                      onChange={(e) => setSmartCriteria({ ...smartCriteria, so_vs: Number(e.target.value) })}
                      className="w-full mt-1 rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-xs font-semibold text-slate-600 flex justify-between">
                    <span>Biên độ lọc quanh giá AI (±%)</span>
                    <span className="text-blue-600 font-bold">±{smartCriteria.tolerance_pct}%</span>
                  </label>
                  <input
                    type="range"
                    min="5"
                    max="60"
                    step="5"
                    value={smartCriteria.tolerance_pct}
                    onChange={(e) => setSmartCriteria({ ...smartCriteria, tolerance_pct: Number(e.target.value) })}
                    className="w-full mt-1"
                  />
                </div>

                <div className="flex gap-2 pt-1">
                  <button
                    type="submit"
                    disabled={loadingAI}
                    className="flex-1 flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-700 text-white font-semibold py-2.5 px-4 rounded-xl text-sm transition cursor-pointer"
                  >
                    <Search className="w-4 h-4" />
                    {loadingAI ? 'AI đang tính...' : 'Dự đoán & Lọc nhà'}
                  </button>
                  {smartResult && (
                    <button
                      type="button"
                      onClick={() => { setSmartResult(null); loadData(); }}
                      className="px-3 py-2.5 rounded-xl border border-slate-300 text-xs font-semibold hover:bg-slate-100 cursor-pointer"
                    >
                      Xem tất cả
                    </button>
                  )}
                </div>
              </form>

              {/* Thẻ kết quả định giá AI chi tiết */}
              {smartResult && (
                <div className="mt-5 p-4 rounded-xl bg-gradient-to-br from-blue-50 to-indigo-50 border border-blue-200 space-y-2">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-bold text-blue-700 uppercase">Giá trị AI ước tính</p>
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 font-semibold">
                      {smartResult.ai_valuation.is_rare_segment ? 'Phân khúc hiếm (Rare)' : 'Phân khúc phổ biến'}
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between">
                    <span className="text-2xl font-extrabold text-blue-900">
                      {smartResult.ai_valuation.predicted_billion} tỷ VNĐ
                    </span>
                    <span className="text-xs font-semibold text-indigo-700">
                      ~ {smartResult.ai_valuation.unit_price_million_m2} tr/m²
                    </span>
                  </div>
                  <p className="text-xs text-slate-600">
                    Khoảng lọc phù hợp: <b>{smartResult.price_range_billion.min} tỷ</b> –{' '}
                    <b>{smartResult.price_range_billion.max} tỷ VNĐ</b>
                  </p>
                  <p className="text-[11px] text-slate-500 flex items-center gap-1">
                    <Cpu className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                    Khớp dữ liệu: {smartResult.ai_valuation.matched_hierarchy_level}
                  </p>
                </div>
              )}
            </aside>

            {/* Cột phải (8 cột): Danh sách bất động sản chào bán */}
            <section className="lg:col-span-8 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 bg-white px-5 py-3.5 rounded-2xl border border-slate-200">
                <div className="flex items-center gap-2">
                  <SlidersHorizontal className="w-4 h-4 text-blue-600" />
                  <h2 className="font-bold text-slate-800">
                    {smartResult
                      ? `Kết quả lọc thông minh theo AI (${listings.length} bất động sản phù hợp)`
                      : `Danh sách Bất động sản đang giao dịch (${listings.length} căn)`}
                  </h2>
                </div>
                {!user && (
                  <span className="text-xs text-amber-700 bg-amber-50 px-3 py-1 rounded-full font-medium">
                    Đăng nhập vai trò Khách hàng để chốt căn trực tuyến
                  </span>
                )}
              </div>

              {listings.length === 0 ? (
                <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center text-slate-500">
                  Không tìm thấy căn nhà nào trong khoảng giá AI này. Hãy tăng biên độ lọc (±%) hoặc bấm "Xem tất cả".
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {listings.slice(0, 60).map((item) => {
                    const aiPrice = Number(item.ai_estimated_billion || 0);
                    const askPrice = Number(item.asking_price_billion);
                    const isGoodDeal = aiPrice > 0 && askPrice <= aiPrice;

                    return (
                      <div
                        key={item.id}
                        className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm hover:shadow-md transition flex flex-col justify-between"
                      >
                        <div>
                          <div className="flex items-center justify-between gap-2 mb-2">
                            <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-blue-50 text-blue-700">
                              {item.loai_bds}
                            </span>
                            <span
                              className={`text-xs font-semibold px-2.5 py-1 rounded-full ${
                                item.status === 'available'
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : item.status === 'reserved'
                                  ? 'bg-amber-50 text-amber-700'
                                  : 'bg-slate-200 text-slate-700'
                              }`}
                            >
                              {item.status === 'available'
                                ? 'Đang mở bán'
                                : item.status === 'reserved'
                                ? 'Đang chờ duyệt chốt'
                                : 'Đã bán'}
                            </span>
                          </div>

                          <h3 className="font-bold text-slate-900 text-base line-clamp-2">{item.title}</h3>
                          <p className="text-xs text-slate-500 flex items-center gap-1 mt-1.5">
                            <MapPin className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                            {[item.phuong_xa, item.quan_huyen, item.tinh_thanh].filter(Boolean).join(', ')}
                          </p>
                          <p className="text-xs text-slate-600 mt-2 line-clamp-2">{item.description}</p>

                          <div className="grid grid-cols-4 gap-2 mt-4 pt-3 border-t border-slate-100 text-xs text-slate-600">
                            <span className="flex items-center gap-1"><Maximize2 className="w-3.5 h-3.5" /> {item.dien_tich}m²</span>
                            <span className="flex items-center gap-1"><Layers className="w-3.5 h-3.5" /> {item.so_tang} tầng</span>
                            <span className="flex items-center gap-1"><BedDouble className="w-3.5 h-3.5" /> {item.so_pn} PN</span>
                            <span className="flex items-center gap-1"><Bath className="w-3.5 h-3.5" /> {item.so_vs} WC</span>
                          </div>
                        </div>

                        <div className="mt-4 pt-3 border-t border-slate-100">
                          <div className="flex items-end justify-between">
                            <div>
                              <p className="text-[11px] text-slate-400">Giá chào bán</p>
                              <p className="text-xl font-extrabold text-rose-600">{askPrice} tỷ VNĐ</p>
                            </div>
                            {aiPrice > 0 && (
                              <div className="text-right">
                                <p className="text-[11px] text-slate-400">AI định giá</p>
                                <p className={`text-sm font-bold ${isGoodDeal ? 'text-emerald-600' : 'text-slate-700'}`}>
                                  {aiPrice} tỷ {isGoodDeal ? '(Giá tốt)' : ''}
                                </p>
                              </div>
                            )}
                          </div>

                          <div className="mt-3 flex items-center justify-between gap-2">
                            <span className="text-xs text-slate-500">Người bán: <b>{item.seller_name}</b></span>
                            {(!user || user.role === 'customer') && item.status === 'available' && (
                              <button
                                onClick={() => handleCloseDeal(item)}
                                className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold px-4 py-2 rounded-xl transition cursor-pointer"
                              >
                                <Handshake className="w-4 h-4" /> Chốt nhà này
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB 2: ĐĂNG TIN CHÀO BÁN (ROLE KINH DOANH / ADMIN) */}
        {activeTab === 'post-listing' && (user?.role === 'seller' || user?.role === 'admin') && (
          <div className="max-w-4xl mx-auto bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
            <h2 className="text-xl font-bold text-slate-900 mb-1">Đăng Tin Chào Bán Bất Động Sản</h2>
            <p className="text-sm text-slate-500 mb-6">
              Sử dụng trợ lý định giá AI 63 Tỉnh/Thành để tham khảo giá thị trường trước khi niêm yết giá chào bán.
            </p>

            <form onSubmit={handleCreateListing} className="space-y-4">
              <div>
                <label className="text-sm font-semibold text-slate-700">Tiêu đề tin rao bán *</label>
                <input
                  required
                  placeholder="VD: Bán nhà mặt phố Cầu Giấy 65m2, 5 tầng kinh doanh sầm uất"
                  value={newPost.title}
                  onChange={(e) => setNewPost({ ...newPost, title: e.target.value })}
                  className="w-full mt-1 rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm"
                />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="text-sm font-semibold text-slate-700">Tỉnh / Thành phố *</label>
                  <select
                    value={newPost.tinh_thanh}
                    onChange={(e) => {
                      const prov = e.target.value;
                      const wards = meta.wards_by_province?.[prov] || [];
                      setNewPost((prev) => ({
                        ...prev,
                        tinh_thanh: prov,
                        quan_huyen: '',
                        phuong_xa: wards[0] || '',
                      }));
                    }}
                    className="w-full mt-1 rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm bg-white"
                  >
                    {meta.provinces.map((p) => (
                      <option key={p} value={p}>{p}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-sm font-semibold text-slate-700">Phường / Xã *</label>
                  <select
                    value={newPost.phuong_xa}
                    disabled={!sellerWards.length}
                    onChange={(e) =>
                      setNewPost((prev) => ({
                        ...prev,
                        phuong_xa: e.target.value,
                      }))
                    }
                    className="w-full mt-1 rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm bg-white disabled:bg-slate-100"
                  >
                    <option value="">-- Chọn Phường/Xã --</option>
                    {sellerWards.map((w) => (
                      <option key={w} value={w}>{w}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
                <div className="col-span-2 md:col-span-1">
                  <label className="text-sm font-semibold text-slate-700">Loại BĐS</label>
                  <select
                    value={newPost.loai_bds}
                    onChange={(e) => setNewPost({ ...newPost, loai_bds: e.target.value })}
                    className="w-full mt-1 rounded-xl border border-slate-300 px-3 py-2.5 text-sm bg-white"
                  >
                    {meta.property_types.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-sm font-semibold text-slate-700">Diện tích (m²)</label>
                  <input
                    type="number"
                    required
                    min="8"
                    value={newPost.dien_tich}
                    onChange={(e) => setNewPost({ ...newPost, dien_tich: Number(e.target.value) })}
                    className="w-full mt-1 rounded-xl border border-slate-300 px-3 py-2.5 text-sm"
                  />
                </div>
                <div>
                  <label className="text-sm font-semibold text-slate-700">Số tầng</label>
                  <input
                    type="number"
                    min="0"
                    value={newPost.so_tang}
                    onChange={(e) => setNewPost({ ...newPost, so_tang: Number(e.target.value) })}
                    className="w-full mt-1 rounded-xl border border-slate-300 px-3 py-2.5 text-sm"
                  />
                </div>
                <div>
                  <label className="text-sm font-semibold text-slate-700">Phòng ngủ</label>
                  <input
                    type="number"
                    min="0"
                    value={newPost.so_pn}
                    onChange={(e) => setNewPost({ ...newPost, so_pn: Number(e.target.value) })}
                    className="w-full mt-1 rounded-xl border border-slate-300 px-3 py-2.5 text-sm"
                  />
                </div>
                <div>
                  <label className="text-sm font-semibold text-slate-700">Số WC</label>
                  <input
                    type="number"
                    min="0"
                    value={newPost.so_vs}
                    onChange={(e) => setNewPost({ ...newPost, so_vs: Number(e.target.value) })}
                    className="w-full mt-1 rounded-xl border border-slate-300 px-3 py-2.5 text-sm"
                  />
                </div>
              </div>

              <div className="p-4 rounded-xl bg-blue-50 border border-blue-200 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <label className="text-sm font-bold text-blue-900 block">Giá chào bán (Tỷ VNĐ) *</label>
                  <input
                    type="number"
                    step="0.05"
                    required
                    value={newPost.asking_price_billion}
                    onChange={(e) => setNewPost({ ...newPost, asking_price_billion: Number(e.target.value) })}
                    className="mt-1 rounded-lg border border-blue-300 bg-white px-3.5 py-2 text-base font-bold text-rose-600 w-48"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleSuggestPriceForSeller}
                  disabled={loadingAI}
                  className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold px-4 py-2.5 rounded-xl text-sm cursor-pointer"
                >
                  <TrendingUp className="w-4 h-4" />
                  {loadingAI ? 'Đang định giá...' : 'AI Gợi ý giá thị trường'}
                </button>
              </div>

              <div>
                <label className="text-sm font-semibold text-slate-700">Mô tả chi tiết pháp lý, vị trí</label>
                <textarea
                  rows="3"
                  value={newPost.description}
                  onChange={(e) => setNewPost({ ...newPost, description: e.target.value })}
                  className="w-full mt-1 rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm"
                />
              </div>

              <button
                type="submit"
                className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-3 rounded-xl transition cursor-pointer"
              >
                Đăng tin lên Sàn Giao Dịch
              </button>
            </form>
          </div>
        )}

        {/* TAB 3: DANH SÁCH CHỐT NHÀ (KHÁCH HÀNG & KINH DOANH) */}
        {(activeTab === 'my-deals' || activeTab === 'seller-deals') && user && (
          <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
            <h2 className="text-xl font-bold mb-4">
              {user.role === 'customer'
                ? 'Lịch sử Yêu cầu Chốt Nhà của bạn'
                : 'Quản lý Yêu cầu Chốt Nhà từ Khách hàng'}
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-100 text-slate-700 font-semibold">
                  <tr>
                    <th className="p-3">Bất động sản</th>
                    <th className="p-3">Khu vực</th>
                    <th className="p-3">Giá chốt</th>
                    <th className="p-3">Khách hàng</th>
                    <th className="p-3">Trạng thái</th>
                    {user.role !== 'customer' && <th className="p-3">Thao tác</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {deals.map((d) => (
                    <tr key={d.id}>
                      <td className="p-3 font-medium">{d.listing_title}</td>
                      <td className="p-3">{d.quan_huyen}, {d.tinh_thanh}</td>
                      <td className="p-3 font-bold text-rose-600">{d.offered_price_billion} tỷ</td>
                      <td className="p-3">{d.customer_name} ({d.customer_phone || 'N/A'})</td>
                      <td className="p-3">
                        <span
                          className={`px-2.5 py-1 rounded-full text-xs font-semibold ${
                            d.status === 'confirmed'
                              ? 'bg-emerald-100 text-emerald-700'
                              : d.status === 'rejected'
                              ? 'bg-red-100 text-red-700'
                              : 'bg-amber-100 text-amber-700'
                          }`}
                        >
                          {d.status === 'confirmed'
                            ? 'Đã chốt thành công'
                            : d.status === 'rejected'
                            ? 'Đã từ chối'
                            : 'Chờ xác nhận'}
                        </span>
                      </td>
                      {user.role !== 'customer' && (
                        <td className="p-3 flex gap-2">
                          {d.status === 'pending' && (
                            <>
                              <button
                                onClick={() => handleDealDecision(d.id, 'confirmed')}
                                className="bg-emerald-600 text-white px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer"
                              >
                                Xác nhận bán
                              </button>
                              <button
                                onClick={() => handleDealDecision(d.id, 'rejected')}
                                className="bg-slate-200 text-slate-700 px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer"
                              >
                                Từ chối
                              </button>
                            </>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 4: QUẢN TRỊ ADMIN */}
        {activeTab === 'admin' && user?.role === 'admin' && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="bg-white p-5 rounded-2xl border border-slate-200">
                <p className="text-xs text-slate-500 font-semibold uppercase">Tổng tài khoản</p>
                <p className="text-3xl font-extrabold text-slate-900 mt-1">{adminUsers.length}</p>
              </div>
              <div className="bg-white p-5 rounded-2xl border border-slate-200">
                <p className="text-xs text-slate-500 font-semibold uppercase">Tổng tin đăng trên sàn</p>
                <p className="text-3xl font-extrabold text-blue-600 mt-1">{listings.length}</p>
              </div>
              <div className="bg-white p-5 rounded-2xl border border-slate-200">
                <p className="text-xs text-slate-500 font-semibold uppercase">Tổng giao dịch chốt căn</p>
                <p className="text-3xl font-extrabold text-emerald-600 mt-1">{deals.length}</p>
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-6">
              <h3 className="font-bold text-lg mb-4 flex items-center gap-2">
                <Users className="w-5 h-5 text-blue-600" /> Phân quyền & Trạng thái Người dùng (RBAC)
              </h3>
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-100">
                  <tr>
                    <th className="p-3">Họ tên</th>
                    <th className="p-3">Email</th>
                    <th className="p-3">Vai trò</th>
                    <th className="p-3">Đổi quyền</th>
                    <th className="p-3">Khóa / Mở</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {adminUsers.map((u) => (
                    <tr key={u.id}>
                      <td className="p-3 font-medium">{u.full_name}</td>
                      <td className="p-3">{u.email}</td>
                      <td className="p-3 uppercase font-semibold text-xs">{u.role}</td>
                      <td className="p-3">
                        <select
                          value={u.role}
                          onChange={(e) => handleAdminUpdateUser(u.id, { role: e.target.value })}
                          className="border rounded-lg px-2.5 py-1 text-xs bg-white"
                        >
                          <option value="customer">customer (Khách)</option>
                          <option value="seller">seller (Kinh doanh)</option>
                          <option value="admin">admin (Quản trị)</option>
                        </select>
                      </td>
                      <td className="p-3">
                        <button
                          onClick={() => handleAdminUpdateUser(u.id, { is_active: !u.is_active })}
                          className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                            u.is_active ? 'bg-emerald-50 text-emerald-700' : 'bg-red-100 text-red-700'
                          }`}
                        >
                          {u.is_active ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                          {u.is_active ? 'Đang hoạt động' : 'Đã khóa'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-6">
              <h3 className="font-bold text-lg mb-4">Kiểm duyệt Tất cả Tin đăng</h3>
              <div className="space-y-2">
                {listings.slice(0, 60).map((l) => (
                  <div key={l.id} className="flex items-center justify-between p-3 border rounded-xl">
                    <div>
                      <p className="font-semibold text-sm">{l.title}</p>
                      <p className="text-xs text-slate-500">
                        {l.tinh_thanh} • {l.asking_price_billion} tỷ • Đăng bởi: {l.seller_name}
                      </p>
                    </div>
                    <button
                      onClick={() => handleDeleteListing(l.id)}
                      className="text-red-600 hover:bg-red-50 p-2 rounded-lg cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </main>

      {/* ==================== MODAL LOGIN / REGISTER + DEMO 1-CLICK ==================== */}
      {showAuthModal && (
        <AuthModal
          onClose={() => setShowAuthModal(false)}
          onSuccess={(data) => {
            localStorage.setItem('token', data.token);
            localStorage.setItem('user', JSON.stringify(data.user));
            setUser(data.user);
            setShowAuthModal(false);
            notify(`Xin chào ${data.user.full_name}!`);
          }}
        />
      )}
    </div>
  );
}

function AuthModal({ onClose, onSuccess }) {
  const [isRegister, setIsRegister] = useState(false);
  const [form, setForm] = useState({
    full_name: '',
    email: 'khach@bds.vn',
    password: '123456',
    phone: '',
    role: 'customer',
  });
  const [err, setErr] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    try {
      const endpoint = isRegister ? '/auth/register' : '/auth/login';
      const data = await apiRequest(endpoint, {
        method: 'POST',
        body: JSON.stringify(form),
      });
      onSuccess(data);
    } catch (error) {
      setErr(error.message);
    }
  };

  const quickLogin = async (email) => {
    try {
      const data = await apiRequest('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password: '123456' }),
      });
      onSuccess(data);
    } catch (error) {
      setErr(error.message);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl">
        <div className="flex justify-between items-center mb-4">
          <h3 className="text-lg font-bold">{isRegister ? 'Đăng ký Tài khoản mới' : 'Đăng nhập Hệ thống'}</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-700 cursor-pointer">✕</button>
        </div>

        {!isRegister && (
          <div className="mb-4 p-3 rounded-xl bg-slate-50 border border-slate-200">
            <p className="text-xs font-semibold text-slate-500 mb-2">Đăng nhập nhanh 1-click theo Role mẫu:</p>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => quickLogin('khach@bds.vn')}
                className="bg-blue-100 text-blue-800 py-1.5 rounded-lg text-xs font-bold hover:bg-blue-200 cursor-pointer"
              >
                Khách hàng
              </button>
              <button
                type="button"
                onClick={() => quickLogin('kinhdoanh@bds.vn')}
                className="bg-emerald-100 text-emerald-800 py-1.5 rounded-lg text-xs font-bold hover:bg-emerald-200 cursor-pointer"
              >
                Kinh doanh
              </button>
              <button
                type="button"
                onClick={() => quickLogin('admin@bds.vn')}
                className="bg-amber-100 text-amber-800 py-1.5 rounded-lg text-xs font-bold hover:bg-amber-200 cursor-pointer"
              >
                Admin
              </button>
            </div>
          </div>
        )}

        <form onSubmit={submit} className="space-y-3">
          {isRegister && (
            <>
              <input
                required
                placeholder="Họ và tên"
                value={form.full_name}
                onChange={(e) => setForm({ ...form, full_name: e.target.value })}
                className="w-full border rounded-xl px-3.5 py-2.5 text-sm"
              />
              <select
                value={form.role}
                onChange={(e) => setForm({ ...form, role: e.target.value })}
                className="w-full border rounded-xl px-3.5 py-2.5 text-sm bg-white"
              >
                <option value="customer">Vai trò: Khách hàng (Xem & Chốt nhà)</option>
                <option value="seller">Vai trò: User Kinh doanh (Đăng bài chào bán)</option>
              </select>
            </>
          )}

          <input
            type="email"
            required
            placeholder="Email"
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
            className="w-full border rounded-xl px-3.5 py-2.5 text-sm"
          />
          <input
            type="password"
            required
            placeholder="Mật khẩu"
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
            className="w-full border rounded-xl px-3.5 py-2.5 text-sm"
          />

          {err && <p className="text-xs text-red-600 font-medium">{err}</p>}

          <button
            type="submit"
            className="w-full bg-blue-600 hover:bg-blue-700 text-white font-bold py-2.5 rounded-xl text-sm cursor-pointer"
          >
            {isRegister ? 'Tạo tài khoản' : 'Đăng nhập'}
          </button>
        </form>

        <p className="text-center text-xs text-slate-500 mt-4">
          {isRegister ? 'Đã có tài khoản?' : 'Chưa có tài khoản?'}{' '}
          <button
            type="button"
            onClick={() => setIsRegister(!isRegister)}
            className="text-blue-600 font-bold underline cursor-pointer"
          >
            {isRegister ? 'Đăng nhập ngay' : 'Đăng ký miễn phí'}
          </button>
        </p>
      </div>
    </div>
  );
}