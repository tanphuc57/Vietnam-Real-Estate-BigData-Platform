const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';
const AI_API_BASE = import.meta.env.VITE_AI_API_URL || 'http://localhost:8000';

export async function aiRequest(path, options = {}) {
  const res = await fetch(`${AI_API_BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || data.error || `AI Service error: ${res.status}`);
  }
  return data;
}

export async function apiRequest(path, options = {}) {
  const token = localStorage.getItem('token');
  const headers = {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(options.headers || {}),
  };

  const res = await fetch(`${API_BASE}${path}`, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || 'Có lỗi xảy ra khi kết nối máy chủ.');
  }
  return data;
}

export const FALLBACK_PROVINCES = [
  'Hà Nội', 'Hồ Chí Minh', 'Đà Nẵng', 'Hải Phòng', 'Cần Thơ',
  'Bình Dương', 'Đồng Nai', 'Khánh Hòa', 'Quảng Ninh', 'Hưng Yên', 'Bắc Ninh', 'Lâm Đồng'
];

export const FALLBACK_PROP_TYPES = [
  'Nhà riêng', 'Chung cư', 'Nhà mặt phố', 'Biệt thự liền kề', 'Đất nền', 'Văn phòng/Mặt bằng'
];