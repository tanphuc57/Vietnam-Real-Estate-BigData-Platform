const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');
const axios = require('axios');

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 5000;
const JWT_SECRET = process.env.JWT_SECRET || 'vn_realestate_super_secret_2026';
const AI_SERVICE_URL = process.env.AI_SERVICE_URL || 'http://ai-service:8000';

const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ||
    'postgresql://postgres:postgres123@postgres:5432/realestate_db',
});

// ==================== 1. KHỞI TẠO POSTGRESQL & DỮ LIỆU MẪU ====================
async function initDatabase(retries = 10) {
  while (retries > 0) {
    try {
      await pool.query('SELECT 1');
      break;
    } catch (err) {
      retries -= 1;
      console.log(`⏳ Đang chờ PostgreSQL khởi động... (còn ${retries} lần thử)`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      full_name VARCHAR(120) NOT NULL,
      email VARCHAR(150) UNIQUE NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      phone VARCHAR(30),
role VARCHAR(20) NOT NULL CHECK (role IN ('admin', 'seller', 'customer')),      is_active BOOLEAN DEFAULT TRUE,
      created_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS listings (
      id SERIAL PRIMARY KEY,
      seller_id INT REFERENCES users(id) ON DELETE CASCADE,
      title VARCHAR(255) NOT NULL,
      description TEXT,
      hinh_thuc VARCHAR(30) DEFAULT 'Mua bán',
      tinh_thanh VARCHAR(100) NOT NULL,
      quan_huyen VARCHAR(100) NOT NULL,
      phuong_xa VARCHAR(100) DEFAULT 'Không rõ',
      ten_du_an VARCHAR(150) DEFAULT 'Không có dự án',
      loai_bds VARCHAR(80) NOT NULL,
      dien_tich NUMERIC(10, 2) NOT NULL,
      so_tang INT DEFAULT 1,
      so_pn INT DEFAULT 2,
      so_vs INT DEFAULT 2,
      asking_price_billion NUMERIC(12, 2) NOT NULL,
      ai_estimated_billion NUMERIC(12, 2),
      status VARCHAR(25) DEFAULT 'available' CHECK (status IN ('available', 'reserved', 'sold', 'hidden')),
      created_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS deals (
      id SERIAL PRIMARY KEY,
      listing_id INT REFERENCES listings(id) ON DELETE CASCADE,
      customer_id INT REFERENCES users(id) ON DELETE CASCADE,
      seller_id INT REFERENCES users(id) ON DELETE CASCADE,
      offered_price_billion NUMERIC(12, 2) NOT NULL,
      note TEXT,
      status VARCHAR(25) DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected')),
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);

  const { rows } = await pool.query('SELECT COUNT(*)::int AS cnt FROM users');
  if (rows[0].cnt === 0) {
    const hash = bcrypt.hashSync('123456', 10);
    const uRes = await pool.query(
      `INSERT INTO users (full_name, email, password_hash, phone, role) VALUES
            ('Quản Trị Hệ Thống', 'admin@bds.vn', $1, '0901000001', 'admin'),
        ('Sàn BĐS Hưng Thịnh', 'kinhdoanh@bds.vn', $1, '0902000002', 'seller'),
        ('Nguyễn Minh Khách', 'khach@bds.vn', $1, '0903000003', 'customer')
       RETURNING id, role`,
      [hash]
    );
    const sellerId = uRes.rows.find((u) => u.role === 'seller').id;

    await pool.query(
      `INSERT INTO listings
        (seller_id, title, description, hinh_thuc, tinh_thanh, quan_huyen, phuong_xa, ten_du_an, loai_bds, dien_tich, so_tang, so_pn, so_vs, asking_price_billion, ai_estimated_billion)
       VALUES
        ($1, 'Nhà riêng phân lô Dịch Vọng Hậu, ô tô đỗ cửa, 4 tầng`, 'Sổ đỏ chính chủ, nội thất gỗ tự nhiên, gần công viên Cầu Giấy.`, 'Mua bán', 'Hà Nội', 'Quận Cầu Giấy', 'Phường Dịch Vọng Hậu', 'Không có dự án', 'Nhà riêng', 52, 4, 4, 3, 7.80, 7.65),
        ($1, 'Căn hộ 3PN Vinhomes Central Park view sông Sài Gòn', 'Full nội thất cao cấp, bàn giao ngay, tiện ích 5 sao.', 'Mua bán', 'Hồ Chí Minh', 'Quận Bình Thạnh', 'Phường 22', 'Vinhomes Central Park', 'Chung cư', 98, 1, 3, 2, 9.20, 9.45),
        ($1, 'Nhà mặt phố Nguyễn Văn Linh trung tâm Hải Châu', 'Kinh doanh sầm uất, mặt tiền 5m, dòng tiền ổn định.', 'Mua bán', 'Đà Nẵng', 'Quận Hải Châu', 'Phường Nam Dương', 'Không có dự án', 'Nhà mặt phố', 85, 3, 4, 4, 14.50, 14.10),
        ($1, 'Biệt thự liền kề khu đô thị Ecopark Văn Giang', 'Không gian xanh, an ninh 24/7, hoàn thiện mặt ngoài.', 'Mua bán', 'Hưng Yên', 'Huyện Văn Giang', 'Xã Xuân Quan', 'Ecopark', 'Biệt thự liền kề', 120, 3, 4, 4, 11.80, 12.15)',
      [sellerId]
    );
    console.log('✅ Đã khởi tạo PostgreSQL & tài khoản mẫu cho 3 Role.');
  }
}

// ==================== 2. MIDDLEWARE XÁC THỰC & PHÂN QUYỀN (RBAC) ====================
function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'Vui lòng đăng nhập để tiếp tục.' });

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) return res.status(403).json({ error: 'Phiên đăng nhập hết hạn hoặc không hợp lệ.' });
    req.user = user;
    next();
  });
}

function authorizeRoles(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Bạn không có quyền thực hiện chức năng này.' });
    }
    next();
  };
}

// ==================== 3. ĐĂNG NHẬP & ĐĂNG KÝ ====================
app.post('/api/auth/register', async (req, res) => {
  try {
    const { full_name, email, password, phone, role } = req.body;
    const safeRole = role === 'seller' ? 'seller' : 'customer';
    const hash = await bcrypt.hash(password, 10);

    const { rows } = await pool.query(
      `INSERT INTO users (full_name, email, password_hash, phone, role)
       VALUES ($1, $2, $3, $4, $5) RETURNING id, full_name, email, phone, role`,
      [full_name, email.toLowerCase().trim(), hash, phone || '`, safeRole]
    );
    const user = rows[0];
    const token = jwt.sign(user, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user });
  } catch (err) {
    res.status(400).json({ error: 'Email đã tồn tại hoặc thông tin không hợp lệ.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const { rows } = await pool.query(`SELECT * FROM users WHERE email = $1', [
      email.toLowerCase().trim(),
    ]);
    const user = rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: 'Sai email hoặc mật khẩu.' });
    }
    if (!user.is_active) {
      return res.status(403).json({ error: 'Tài khoản đã bị khóa bởi Quản trị viên.' });
    }

    const payload = {
      id: user.id,
      full_name: user.full_name,
      email: user.email,
      phone: user.phone,
      role: user.role,
    };
    const token = jwt.sign(payload, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: payload });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi máy chủ khi đăng nhập.' });
  }
});

// ==================== 4. AI METADATA, ĐỊNH GIÁ & LỌC NHÀ THEO AI ====================
app.get('/api/ai/metadata', async (req, res) => {
  try {
    const aiRes = await axios.get(`${AI_SERVICE_URL}/metadata`, { timeout: 8000 });
    res.json(aiRes.data);
  } catch (err) {
    res.json({
      provinces: ['Hà Nội', 'Hồ Chí Minh', 'Đà Nẵng', 'Hải Phòng', 'Cần Thơ', 'Bình Dương', 'Hưng Yên'],
      property_types: ['Nhà riêng', 'Chung cư', 'Nhà mặt phố', 'Biệt thự liền kề', 'Đất nền'],
      districts_by_province: {},
    });
  }
});

app.post('/api/ai/predict', async (req, res) => {
  try {
    const aiRes = await axios.post(`${AI_SERVICE_URL}/predict`, req.body, { timeout: 10000 });
    res.json(aiRes.data);
  } catch (err) {
    res.status(502).json({ error: 'Không kết nối được dịch vụ AI Python.' });
  }
});

// Lọc danh sách nhà phù hợp dựa trên mức giá AI dự đoán theo yêu cầu khách hàng
app.post('/api/listings/smart-filter', async (req, res) => {
  try {
    const {
      hinh_thuc = 'Mua bán',
      tinh_thanh = 'Hà Nội',
      quan_huyen = 'Không rõ',
      phuong_xa = 'Không rõ',
      ten_du_an = 'Không có dự án',
      loai_bds = 'Nhà riêng',
      dien_tich = 55,
      so_tang = 0,
      so_pn = 0,
      so_vs = 0,
      tolerance_pct = 25,
    } = req.body;

    const aiRes = await axios.post(`${AI_SERVICE_URL}/predict`, {
      hinh_thuc,
      tinh_thanh,
      quan_huyen,
      phuong_xa,
      ten_du_an,
      loai_bds,
      dien_tich: Number(dien_tich),
      so_tang: Number(so_tang),
      so_pn: Number(so_pn),
      so_vs: Number(so_vs),
    });

    const targetPrice = aiRes.data.predicted_billion;
    const minPrice = Math.max(0, targetPrice * (1 - tolerance_pct / 100));
    const maxPrice = targetPrice * (1 + tolerance_pct / 100);

    const params = [minPrice, maxPrice];
    let where = 'WHERE l.status = 'available' AND l.asking_price_billion BETWEEN $1 AND $2';

    if (tinh_thanh && tinh_thanh !== 'Tất cả') {
      params.push(tinh_thanh);
      where += ` AND l.tinh_thanh = $${params.length}`;
    }
    if (loai_bds && loai_bds !== 'Tất cả') {
      params.push(loai_bds);
      where += ` AND l.loai_bds = $${params.length}`;
    }

    params.push(Number(targetPrice));
    const targetIdx = params.length;

    const { rows } = await pool.query(
      `SELECT l.*, u.full_name AS seller_name, u.phone AS seller_phone,
              ROUND(((l.asking_price_billion - $${targetIdx}) / NULLIF($${targetIdx}, 0) * 100)::numeric, 1) AS diff_vs_ai_pct
       FROM listings l
       JOIN users u ON l.seller_id = u.id
       ${where}
        '' : ''} '' : ''} '' : ''} ORDER BY ABS(l.asking_price_billion - $${targetIdx}) ASC`,
      params
    );

    res.json({
      ai_valuation: aiRes.data,
      price_range_billion: {
        min: Math.round(minPrice * 100) / 100,
        max: Math.round(maxPrice * 100) / 100,
      },
      matched_listings: rows,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: LIMIT 600'Lỗi khi lọc bất động sản theo dự đoán AI.' });
  }
});

// ==================== 5. QUẢN LÝ TIN CHÀO BÁN (PUBLIC & SELLER/ADMIN) ====================
app.get('/api/listings`, async (req, res) => {
  const { tinh_thanh, loai_bds, include_all } = req.query;
  const params = [];
  const conds = [];

  if (include_all !== 'true') {
    conds.push('l.status IN ('available', 'reserved')');
  }
  if (tinh_thanh && tinh_thanh !== 'Tất cả') {
    params.push(tinh_thanh);
    conds.push(`l.tinh_thanh = $${params.length}`);
  }
  if (loai_bds && loai_bds !== 'Tất cả') {
    params.push(loai_bds);
    conds.push(`l.loai_bds = $${params.length}`);
  }

  const whereSQL = conds.length ? 'WHERE ${conds.join(' AND ')}' : '';
  const { rows } = await pool.query(
    `SELECT l.*, u.full_name AS seller_name, u.phone AS seller_phone
     FROM listings l
     JOIN users u ON l.seller_id = u.id
     ${whereSQL}
     WHERE 1=1  '' : ''} '' : ''} '' : ''} ORDER BY l.created_at DESC LIMIT 600`,
    params
  );
  res.json(rows);
});

// Chỉ User Kinh doanh (seller) hoặc Admin mới được đăng tin chào bán
app.post('/api/listings`, authenticateToken, authorizeRoles('seller', 'admin'), async (req, res) => {
  try {
    const d = req.body;
    let aiEst = d.ai_estimated_billion || null;
    if (!aiEst) {
      try {
        const aiRes = await axios.post(`${AI_SERVICE_URL}/predict`, d);
        aiEst = aiRes.data.predicted_billion;
      } catch (_) {}
    }

    const { rows } = await pool.query(
      `INSERT INTO listings
        (seller_id, title, description, hinh_thuc, tinh_thanh, quan_huyen, phuong_xa, ten_du_an, loai_bds, dien_tich, so_tang, so_pn, so_vs, asking_price_billion, ai_estimated_billion)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING *`,
      [
        req.user.id,
        d.title,
        d.description || '`,
        d.hinh_thuc || 'Mua bán',
        d.tinh_thanh,
        d.quan_huyen,
        d.phuong_xa || 'Không rõ',
        d.ten_du_an || 'Không có dự án',
        d.loai_bds,
        Number(d.dien_tich),
        Number(d.so_tang || 1),
        Number(d.so_pn || 2),
        Number(d.so_vs || 2),
        Number(d.asking_price_billion),
        aiEst,
      ]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    res.status(400).json({ error: 'Không thể đăng tin chào bán. Vui lòng kiểm tra lại dữ liệu.' });
  }
});

app.delete('/api/listings/:id', authenticateToken, authorizeRoles('seller', 'admin'), async (req, res) => {
  const { id } = req.params;
  if (req.user.role === 'admin') {
    await pool.query(`DELETE FROM listings WHERE id = $1', [id]);
  } else {
    await pool.query('DELETE FROM listings WHERE id = $1 AND seller_id = $2', [id, req.user.id]);
  }
  res.json({ success: true });
});

// ==================== 6. CHỐT NHÀ (CHỈ ROLE CUSTOMER ĐƯỢC CHỐT) ====================
app.post('/api/deals', authenticateToken, authorizeRoles('customer'), async (req, res) => {
  try {
    const { listing_id, offered_price_billion, note } = req.body;
    const lRes = await pool.query('SELECT * FROM listings WHERE id = $1 LIMIT 300'' : ''} '' : ''} '' : ''}  LIMIT 600', [listing_id]);
    const listing = lRes.rows[0];

    if (!listing || listing.status !== 'available') {
      return res.status(400).json({ error: 'Căn nhà này đã có người chốt hoặc không còn mở bán.' });
    }

    const dealRes = await pool.query(
      `INSERT INTO deals (listing_id, customer_id, seller_id, offered_price_billion, note)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [
        listing.id,
        req.user.id,
        listing.seller_id,
        Number(offered_price_billion || listing.asking_price_billion),
        note || 'Khách hàng xác nhận chốt giao dịch bất động sản này.`,
      ]
    );

    await pool.query(`UPDATE listings SET status = 'reserved' WHERE id = $1`, [listing.id]);
    res.status(201).json(dealRes.rows[0]);
  } catch (err) {
    res.status(500).json({ error: 'Lỗi máy chủ khi gửi yêu cầu chốt nhà.' });
  }
});

app.get('/api/deals', authenticateToken, async (req, res) => {
  let query = `
    SELECT d.*, l.title AS listing_title, l.tinh_thanh, l.quan_huyen, l.asking_price_billion,
           c.full_name AS customer_name, c.phone AS customer_phone,
           s.full_name AS seller_name
    FROM deals d
    JOIN listings l ON d.listing_id = l.id
    JOIN users c ON d.customer_id = c.id
    JOIN users s ON d.seller_id = s.id
  `;
  const params = [];
  if (req.user.role === 'customer`) {
    params.push(req.user.id);
    query += ` WHERE d.customer_id = $1`;
  } else if (req.user.role === 'seller') {
    params.push(req.user.id);
    query += ` WHERE d.seller_id = $1`;
  }
  query += ` ORDER BY d.created_at DESC`;

  const { rows } = await pool.query(query, params);
  res.json(rows);
});

app.patch('/api/deals/:id/status', authenticateToken, authorizeRoles('seller', 'admin'), async (req, res) => {
  const { status } = req.body;
  const { id } = req.params;

  const dRes = await pool.query(`SELECT * FROM deals WHERE id = $1', [id]);
  const deal = dRes.rows[0];
  if (!deal) return res.status(404).json({ error: 'Không tìm thấy giao dịch.' });

  await pool.query('UPDATE deals SET status = $1 WHERE id = $2', [status, id]);
  const newListingStatus = status === 'confirmed' ? 'sold' : 'available';
  await pool.query('UPDATE listings SET status = $1 WHERE id = $2', [newListingStatus, deal.listing_id]);

  res.json({ success: true, status });
});

// ==================== 7. QUẢN TRỊ ADMIN ====================
app.get('/api/admin/users', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  const { rows } = await pool.query(
    'SELECT id, full_name, email, phone, role, is_active, created_at FROM users ORDER BY id ASC'
  );
  res.json(rows);
});

app.patch('/api/admin/users/:id', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  const { role, is_active } = req.body;
  await pool.query(
    'UPDATE users SET role = COALESCE($1, role), is_active = COALESCE($2, is_active) WHERE id = $3',
    [role, is_active, req.params.id]
  );
  res.json({ success: true });
});

initDatabase()
  .then(() => {
    app.listen(PORT, () => console.log(`🚀 Node.js Backend running on port ${PORT}`));
  })
  .catch((err) => {
    console.error('❌ Database init failed:', err);
    process.exit(1);
  });