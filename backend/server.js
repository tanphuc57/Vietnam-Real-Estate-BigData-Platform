'use strict';

const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');
const axios = require('axios');

const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));

const PORT = Number(process.env.PORT || 5000);
const JWT_SECRET = process.env.JWT_SECRET || 'vn_realestate_super_secret_2026';
const AI_SERVICE_URL = process.env.AI_SERVICE_URL || 'http://ai-service:8000';

const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ||
    'postgresql://postgres:postgres123@postgres:5432/realestate_db',
});

// ==================== 1. POSTGRESQL INITIALIZATION ====================
async function initDatabase(retries = 10) {
  let connected = false;

  while (retries > 0) {
    try {
      await pool.query('SELECT 1');
      connected = true;
      break;
    } catch (err) {
      retries -= 1;
      console.log(`Đang chờ PostgreSQL khởi động... (còn ${retries} lần thử)`);
      if (retries > 0) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
  }

  if (!connected) {
    throw new Error('Không thể kết nối PostgreSQL sau nhiều lần thử.');
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      full_name VARCHAR(120) NOT NULL,
      email VARCHAR(150) UNIQUE NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      phone VARCHAR(30),
      role VARCHAR(20) NOT NULL CHECK (role IN ('admin', 'seller', 'customer')),
      is_active BOOLEAN DEFAULT TRUE,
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
      status VARCHAR(25) DEFAULT 'available'
        CHECK (status IN ('available', 'reserved', 'sold', 'hidden')),
      created_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS deals (
      id SERIAL PRIMARY KEY,
      listing_id INT REFERENCES listings(id) ON DELETE CASCADE,
      customer_id INT REFERENCES users(id) ON DELETE CASCADE,
      seller_id INT REFERENCES users(id) ON DELETE CASCADE,
      offered_price_billion NUMERIC(12, 2) NOT NULL,
      note TEXT,
      status VARCHAR(25) DEFAULT 'pending'
        CHECK (status IN ('pending', 'confirmed', 'rejected')),
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);

  const userCount = await pool.query('SELECT COUNT(*)::int AS cnt FROM users');
  if (userCount.rows[0].cnt === 0) {
    const passwordHash = await bcrypt.hash('123456', 10);
    const userResult = await pool.query(
      `INSERT INTO users (full_name, email, password_hash, phone, role) VALUES
        ('Quản Trị Hệ Thống', 'admin@bds.vn', $1, '0901000001', 'admin'),
        ('Sàn BĐS Hưng Thịnh', 'kinhdoanh@bds.vn', $1, '0902000002', 'seller'),
        ('Nguyễn Minh Khách', 'khach@bds.vn', $1, '0903000003', 'customer')
       RETURNING id, role`,
      [passwordHash]
    );

    const seller = userResult.rows.find((user) => user.role === 'seller');
    if (!seller) {
      throw new Error('Không tạo được tài khoản seller mẫu.');
    }

    await pool.query(
      `INSERT INTO listings
        (seller_id, title, description, hinh_thuc, tinh_thanh, quan_huyen,
         phuong_xa, ten_du_an, loai_bds, dien_tich, so_tang, so_pn, so_vs,
         asking_price_billion, ai_estimated_billion)
       VALUES
        ($1, 'Nhà riêng phân lô Dịch Vọng Hậu, ô tô đỗ cửa, 4 tầng',
         'Sổ đỏ chính chủ, nội thất gỗ tự nhiên, gần công viên Cầu Giấy.',
         'Mua bán', 'Hà Nội', 'Quận Cầu Giấy', 'Phường Dịch Vọng Hậu',
         'Không có dự án', 'Nhà riêng', 52, 4, 4, 3, 7.80, 7.65),
        ($1, 'Căn hộ 3PN Vinhomes Central Park view sông Sài Gòn',
         'Full nội thất cao cấp, bàn giao ngay, tiện ích 5 sao.',
         'Mua bán', 'Hồ Chí Minh', 'Quận Bình Thạnh', 'Phường 22',
         'Vinhomes Central Park', 'Chung cư', 98, 1, 3, 2, 9.20, 9.45),
        ($1, 'Nhà mặt phố Nguyễn Văn Linh trung tâm Hải Châu',
         'Kinh doanh sầm uất, mặt tiền 5m, dòng tiền ổn định.',
         'Mua bán', 'Đà Nẵng', 'Quận Hải Châu', 'Phường Nam Dương',
         'Không có dự án', 'Nhà mặt phố', 85, 3, 4, 4, 14.50, 14.10),
        ($1, 'Biệt thự liền kề khu đô thị Ecopark Văn Giang',
         'Không gian xanh, an ninh 24/7, hoàn thiện mặt ngoài.',
         'Mua bán', 'Hưng Yên', 'Huyện Văn Giang', 'Xã Xuân Quan',
         'Ecopark', 'Biệt thự liền kề', 120, 3, 4, 4, 11.80, 12.15)`,
      [seller.id]
    );

    console.log('Đã tạo dữ liệu mẫu cho 3 vai trò và 4 bất động sản.');
  }
}

// ==================== 2. AUTHENTICATION AND RBAC ====================
function authenticateToken(req, res, next) {
  const authHeader = req.headers.authorization;
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Vui lòng đăng nhập để tiếp tục.' });
  }

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) {
      return res.status(403).json({ error: 'Phiên đăng nhập hết hạn hoặc không hợp lệ.' });
    }
    req.user = user;
    return next();
  });
}

function authorizeRoles(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Bạn không có quyền thực hiện chức năng này.' });
    }
    return next();
  };
}

// ==================== 3. REGISTER AND LOGIN ====================
app.post('/api/auth/register', async (req, res) => {
  try {
    const { full_name, email, password, phone, role } = req.body;

    if (!full_name || !email || !password) {
      return res.status(400).json({ error: 'Vui lòng nhập họ tên, email và mật khẩu.' });
    }

    const safeRole = role === 'seller' ? 'seller' : 'customer';
    const passwordHash = await bcrypt.hash(password, 10);
    const { rows } = await pool.query(
      `INSERT INTO users (full_name, email, password_hash, phone, role)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, full_name, email, phone, role`,
      [full_name.trim(), email.toLowerCase().trim(), passwordHash, phone || '', safeRole]
    );

    const user = rows[0];
    const token = jwt.sign(user, JWT_SECRET, { expiresIn: '7d' });
    return res.status(201).json({ token, user });
  } catch (err) {
    console.error('Register error:', err.message);
    return res.status(400).json({ error: 'Email đã tồn tại hoặc thông tin không hợp lệ.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: 'Vui lòng nhập email và mật khẩu.' });
    }

    const { rows } = await pool.query(
      'SELECT * FROM users WHERE email = $1',
      [email.toLowerCase().trim()]
    );
    const user = rows[0];

    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: 'Sai email hoặc mật khẩu.' });
    }
    if (!user.is_active) {
      return res.status(403).json({ error: 'Tài khoản đã bị khóa bởi quản trị viên.' });
    }

    const payload = {
      id: user.id,
      full_name: user.full_name,
      email: user.email,
      phone: user.phone,
      role: user.role,
    };
    const token = jwt.sign(payload, JWT_SECRET, { expiresIn: '7d' });
    return res.json({ token, user: payload });
  } catch (err) {
    console.error('Login error:', err.message);
    return res.status(500).json({ error: 'Lỗi máy chủ khi đăng nhập.' });
  }
});

// ==================== 4. AI METADATA, PREDICTION AND SMART FILTER ====================
app.get('/api/ai/metadata', async (req, res) => {
  try {
    const aiResponse = await axios.get(`${AI_SERVICE_URL}/metadata`, { timeout: 8000 });
    return res.json(aiResponse.data);
  } catch (err) {
    console.error('AI metadata error:', err.message);
    return res.json({
      provinces: ['Hà Nội', 'Hồ Chí Minh', 'Đà Nẵng', 'Hải Phòng', 'Cần Thơ', 'Bình Dương', 'Hưng Yên'],
      property_types: ['Nhà riêng', 'Chung cư', 'Nhà mặt phố', 'Biệt thự liền kề', 'Đất nền'],
      districts_by_province: {},
    });
  }
});

app.post('/api/ai/predict', async (req, res) => {
  try {
    const aiResponse = await axios.post(`${AI_SERVICE_URL}/predict`, req.body, { timeout: 10000 });
    return res.json(aiResponse.data);
  } catch (err) {
    console.error('AI prediction error:', err.message);
    return res.status(502).json({ error: 'Không kết nối được dịch vụ AI Python.' });
  }
});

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

    const tolerance = Number(tolerance_pct);
    if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 100) {
      return res.status(400).json({ error: 'tolerance_pct phải nằm trong khoảng 0 đến 100.' });
    }

    const aiResponse = await axios.post(
      `${AI_SERVICE_URL}/predict`,
      {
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
      },
      { timeout: 10000 }
    );

    const targetPrice = Number(aiResponse.data.predicted_billion);
    if (!Number.isFinite(targetPrice) || targetPrice <= 0) {
      return res.status(502).json({ error: 'Dịch vụ AI trả về giá dự đoán không hợp lệ.' });
    }

    const minPrice = Math.max(0, targetPrice * (1 - tolerance / 100));
    const maxPrice = targetPrice * (1 + tolerance / 100);
    const params = [minPrice, maxPrice];
    let where = "WHERE l.status = 'available' AND l.asking_price_billion BETWEEN $1 AND $2";

    if (tinh_thanh && tinh_thanh !== 'Tất cả') {
      params.push(tinh_thanh);
      where += ` AND l.tinh_thanh = $${params.length}`;
    }
    if (loai_bds && loai_bds !== 'Tất cả') {
      params.push(loai_bds);
      where += ` AND l.loai_bds = $${params.length}`;
    }

    params.push(targetPrice);
    const targetIndex = params.length;
    const { rows } = await pool.query(
      `SELECT l.*, u.full_name AS seller_name, u.phone AS seller_phone,
              ROUND(((l.asking_price_billion - $${targetIndex}) /
                NULLIF($${targetIndex}, 0) * 100)::numeric, 1) AS diff_vs_ai_pct
       FROM listings l
       JOIN users u ON l.seller_id = u.id
       ${where}
       ORDER BY ABS(l.asking_price_billion - $${targetIndex}) ASC`,
      params
    );

    return res.json({
      ai_valuation: aiResponse.data,
      price_range_billion: {
        min: Math.round(minPrice * 100) / 100,
        max: Math.round(maxPrice * 100) / 100,
      },
      matched_listings: rows,
    });
  } catch (err) {
    console.error('Smart filter error:', err.message);
    return res.status(500).json({ error: 'Lỗi khi lọc bất động sản theo dự đoán AI.' });
  }
});

// ==================== 5. LISTINGS ====================
app.get('/api/listings', async (req, res) => {
  try {
    const { tinh_thanh, loai_bds, include_all } = req.query;
    const params = [];
    const conditions = [];

    if (include_all !== 'true') {
      conditions.push("l.status IN ('available', 'reserved')");
    }
    if (tinh_thanh && tinh_thanh !== 'Tất cả') {
      params.push(tinh_thanh);
      conditions.push(`l.tinh_thanh = $${params.length}`);
    }
    if (loai_bds && loai_bds !== 'Tất cả') {
      params.push(loai_bds);
      conditions.push(`l.loai_bds = $${params.length}`);
    }

    const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await pool.query(
      `SELECT l.*, u.full_name AS seller_name, u.phone AS seller_phone
       FROM listings l
       JOIN users u ON l.seller_id = u.id
       ${whereSql}
       ORDER BY l.created_at DESC
       LIMIT 600`,
      params
    );
    return res.json(rows);
  } catch (err) {
    console.error('Get listings error:', err.message);
    return res.status(500).json({ error: 'Không thể tải danh sách bất động sản.' });
  }
});

app.post('/api/listings', authenticateToken, authorizeRoles('seller', 'admin'), async (req, res) => {
  try {
    const data = req.body;
    let aiEstimate = data.ai_estimated_billion || null;

    if (!aiEstimate) {
      try {
        const aiResponse = await axios.post(`${AI_SERVICE_URL}/predict`, data, { timeout: 10000 });
        aiEstimate = aiResponse.data.predicted_billion;
      } catch (err) {
        console.warn('Could not get AI estimate while creating listing:', err.message);
      }
    }

    const { rows } = await pool.query(
      `INSERT INTO listings
        (seller_id, title, description, hinh_thuc, tinh_thanh, quan_huyen,
         phuong_xa, ten_du_an, loai_bds, dien_tich, so_tang, so_pn, so_vs,
         asking_price_billion, ai_estimated_billion)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       RETURNING *`,
      [
        req.user.id,
        data.title,
        data.description || '',
        data.hinh_thuc || 'Mua bán',
        data.tinh_thanh,
        data.quan_huyen,
        data.phuong_xa || 'Không rõ',
        data.ten_du_an || 'Không có dự án',
        data.loai_bds,
        Number(data.dien_tich),
        Number(data.so_tang || 1),
        Number(data.so_pn || 2),
        Number(data.so_vs || 2),
        Number(data.asking_price_billion),
        aiEstimate,
      ]
    );
    return res.status(201).json(rows[0]);
  } catch (err) {
    console.error('Create listing error:', err.message);
    return res.status(400).json({ error: 'Không thể đăng tin. Vui lòng kiểm tra lại dữ liệu.' });
  }
});

app.delete('/api/listings/:id', authenticateToken, authorizeRoles('seller', 'admin'), async (req, res) => {
  try {
    const { id } = req.params;
    const result = req.user.role === 'admin'
      ? await pool.query('DELETE FROM listings WHERE id = $1 RETURNING id', [id])
      : await pool.query(
          'DELETE FROM listings WHERE id = $1 AND seller_id = $2 RETURNING id',
          [id, req.user.id]
        );

    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'Không tìm thấy tin đăng hoặc bạn không có quyền xóa.' });
    }
    return res.json({ success: true });
  } catch (err) {
    console.error('Delete listing error:', err.message);
    return res.status(500).json({ error: 'Không thể xóa tin đăng.' });
  }
});

// ==================== 6. DEALS ====================
app.post('/api/deals', authenticateToken, authorizeRoles('customer'), async (req, res) => {
  const client = await pool.connect();
  try {
    const { listing_id, offered_price_billion, note } = req.body;
    await client.query('BEGIN');

    const listingResult = await client.query(
      'SELECT * FROM listings WHERE id = $1 FOR UPDATE',
      [listing_id]
    );
    const listing = listingResult.rows[0];

    if (!listing || listing.status !== 'available') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Bất động sản không tồn tại hoặc không còn mở bán.' });
    }

    const offeredPrice = Number(offered_price_billion || listing.asking_price_billion);
    if (!Number.isFinite(offeredPrice) || offeredPrice <= 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Giá đề nghị không hợp lệ.' });
    }

    const dealResult = await client.query(
      `INSERT INTO deals (listing_id, customer_id, seller_id, offered_price_billion, note)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [
        listing.id,
        req.user.id,
        listing.seller_id,
        offeredPrice,
        note || 'Khách hàng gửi yêu cầu giao dịch bất động sản.',
      ]
    );

    await client.query("UPDATE listings SET status = 'reserved' WHERE id = $1", [listing.id]);
    await client.query('COMMIT');
    return res.status(201).json(dealResult.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Create deal error:', err.message);
    return res.status(500).json({ error: 'Lỗi máy chủ khi gửi yêu cầu giao dịch.' });
  } finally {
    client.release();
  }
});

app.get('/api/deals', authenticateToken, async (req, res) => {
  try {
    let query = `
      SELECT d.*, l.title AS listing_title, l.tinh_thanh, l.quan_huyen,
             l.asking_price_billion,
             c.full_name AS customer_name, c.phone AS customer_phone,
             s.full_name AS seller_name
      FROM deals d
      JOIN listings l ON d.listing_id = l.id
      JOIN users c ON d.customer_id = c.id
      JOIN users s ON d.seller_id = s.id
    `;
    const params = [];

    if (req.user.role === 'customer') {
      params.push(req.user.id);
      query += ' WHERE d.customer_id = $1';
    } else if (req.user.role === 'seller') {
      params.push(req.user.id);
      query += ' WHERE d.seller_id = $1';
    }

    query += ' ORDER BY d.created_at DESC';
    const { rows } = await pool.query(query, params);
    return res.json(rows);
  } catch (err) {
    console.error('Get deals error:', err.message);
    return res.status(500).json({ error: 'Không thể tải danh sách giao dịch.' });
  }
});

app.patch('/api/deals/:id/status', authenticateToken, authorizeRoles('seller', 'admin'), async (req, res) => {
  const client = await pool.connect();
  try {
    const { status } = req.body;
    const { id } = req.params;

    if (!['confirmed', 'rejected', 'pending'].includes(status)) {
      return res.status(400).json({ error: 'Trạng thái giao dịch không hợp lệ.' });
    }

    await client.query('BEGIN');
    const dealResult = req.user.role === 'admin'
      ? await client.query('SELECT * FROM deals WHERE id = $1 FOR UPDATE', [id])
      : await client.query(
          'SELECT * FROM deals WHERE id = $1 AND seller_id = $2 FOR UPDATE',
          [id, req.user.id]
        );
    const deal = dealResult.rows[0];

    if (!deal) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Không tìm thấy giao dịch hoặc bạn không có quyền xử lý.' });
    }

    await client.query('UPDATE deals SET status = $1 WHERE id = $2', [status, id]);
    const listingStatus = status === 'confirmed' ? 'sold' : 'available';
    await client.query('UPDATE listings SET status = $1 WHERE id = $2', [listingStatus, deal.listing_id]);
    await client.query('COMMIT');
    return res.json({ success: true, status });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Update deal status error:', err.message);
    return res.status(500).json({ error: 'Không thể cập nhật trạng thái giao dịch.' });
  } finally {
    client.release();
  }
});

// ==================== 7. ADMIN ====================
app.get('/api/admin/users', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT id, full_name, email, phone, role, is_active, created_at FROM users ORDER BY id ASC'
    );
    return res.json(rows);
  } catch (err) {
    console.error('Get admin users error:', err.message);
    return res.status(500).json({ error: 'Không thể tải danh sách người dùng.' });
  }
});

app.patch('/api/admin/users/:id', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  try {
    const { role, is_active } = req.body;
    if (role !== undefined && !['admin', 'seller', 'customer'].includes(role)) {
      return res.status(400).json({ error: 'Vai trò người dùng không hợp lệ.' });
    }

    const { rows } = await pool.query(
      `UPDATE users
       SET role = COALESCE($1, role), is_active = COALESCE($2, is_active)
       WHERE id = $3
       RETURNING id, full_name, email, phone, role, is_active`,
      [role ?? null, is_active ?? null, req.params.id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Không tìm thấy người dùng.' });
    }
    return res.json({ success: true, user: rows[0] });
  } catch (err) {
    console.error('Update admin user error:', err.message);
    return res.status(500).json({ error: 'Không thể cập nhật người dùng.' });
  }
});

app.get('/api/health', (req, res) => {
  return res.json({ status: 'ok', service: 'backend' });
});

// ==================== 8. START SERVER ====================
initDatabase()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Node.js Backend đang chạy tại cổng ${PORT}`);
    });
  })
  .catch((err) => {
    console.error('Database initialization failed:', err);
    process.exit(1);
  });

module.exports = { app, pool, initDatabase };
