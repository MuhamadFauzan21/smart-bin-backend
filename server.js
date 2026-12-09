const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const { Pool } = require('pg');
const { Resend } = require('resend');

const app = express();

app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 3000;

// ===============================
// DATABASE
// ===============================

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: false,
  },
});

// ===============================
// RESEND
// ===============================

const resend = new Resend(
  process.env.RESEND_API_KEY
);

// ===============================
// PASSWORD HASH
// ===============================

function hashPassword(password) {
  return crypto
    .createHash('sha256')
    .update(password)
    .digest('hex');
}

// ===============================
// RESET TOKEN HASH
// ===============================

function hashResetToken(token) {
  return crypto
    .createHash('sha256')
    .update(token)
    .digest('hex');
}

// ===============================
// DATABASE INIT
// ===============================

async function initDatabase() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY,
        email VARCHAR(255) NOT NULL UNIQUE,
        password TEXT NOT NULL
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS password_reset_tokens (
        id UUID PRIMARY KEY,
        user_id UUID NOT NULL,
        token_hash TEXT NOT NULL,
        expires_at TIMESTAMP NOT NULL,
        used BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS smart_bins (
        id VARCHAR(50) PRIMARY KEY,
        fullness NUMERIC(5,2) NOT NULL DEFAULT 0,
        weight NUMERIC(10,2) NOT NULL DEFAULT 0,
        status VARCHAR(50) NOT NULL DEFAULT 'Normal'
      )
    `);

        // Tabel riwayat perubahan Smart Bin
    await pool.query(`
      CREATE TABLE IF NOT EXISTS smart_bin_history (
        id BIGSERIAL PRIMARY KEY,
        bin_id VARCHAR(50) NOT NULL REFERENCES smart_bins(id),
        fullness NUMERIC(5,2) NOT NULL,
        weight NUMERIC(10,2) NOT NULL,
        status VARCHAR(50) NOT NULL,
        recorded_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Index untuk mempercepat pengambilan riwayat
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_smart_bin_history_bin_time
      ON smart_bin_history (bin_id, recorded_at DESC)
    `);

    console.log('DATABASE SIAP');

  } catch (error) {
    console.error(
      'DATABASE INIT ERROR:',
      error
    );
  }
}

// ===============================
// TEST DATABASE
// ===============================

app.get('/api/test-db', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT NOW()'
    );

    res.json({
      success: true,
      time: result.rows[0].now,
    });

  } catch (error) {

    console.error(
      'TEST DB ERROR:',
      error
    );

    res.status(500).json({
      success: false,
      message: 'Database error.',
    });
  }
});

// ===============================
// REGISTER
// ===============================

app.post('/api/auth/register', async (req, res) => {
  try {

    const {
      email,
      password,
    } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        message:
          'Email dan password wajib diisi.',
      });
    }

    const normalizedEmail =
      email.trim().toLowerCase();

    if (!normalizedEmail.includes('@')) {
      return res.status(400).json({
        message:
          'Email tidak valid.',
      });
    }

    if (password.length < 5) {
      return res.status(400).json({
        message:
          'Password minimal 5 karakter.',
      });
    }

    const existingUser =
      await pool.query(
        `
        SELECT id
        FROM users
        WHERE LOWER(email) = LOWER($1)
        `,
        [normalizedEmail]
      );

    if (existingUser.rows.length > 0) {
      return res.status(409).json({
        message:
          'Email sudah terdaftar.',
      });
    }

    const hashedPassword =
      hashPassword(password);

    const id =
      crypto.randomUUID();

    await pool.query(
      `
      INSERT INTO users (
        id,
        email,
        password
      )
      VALUES ($1, $2, $3)
      `,
      [
        id,
        normalizedEmail,
        hashedPassword,
      ]
    );

    res.status(201).json({
      message:
        'Akun berhasil dibuat.',
    });

  } catch (error) {

    console.error(
      'REGISTER ERROR:',
      error
    );

    res.status(500).json({
      message:
        'Gagal membuat akun.',
    });
  }
});

// ===============================
// LOGIN
// ===============================

app.post('/api/auth/login', async (req, res) => {
  try {

    const {
      email,
      password,
    } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        message:
          'Email dan password wajib diisi.',
      });
    }

    const normalizedEmail =
      email.trim().toLowerCase();

    const result =
      await pool.query(
        `
        SELECT *
        FROM users
        WHERE LOWER(email) = LOWER($1)
        `,
        [normalizedEmail]
      );

    if (result.rows.length === 0) {
      return res.status(401).json({
        message:
          'Email atau password salah.',
      });
    }

    const user = result.rows[0];

    const hashedPassword =
      hashPassword(password);

    if (hashedPassword !== user.password) {
      return res.status(401).json({
        message:
          'Email atau password salah.',
      });
    }

    res.status(200).json({
      message:
        'Login berhasil.',
      user: {
        id: user.id,
        email: user.email,
      },
    });

  } catch (error) {

    console.error(
      'LOGIN ERROR:',
      error
    );

    res.status(500).json({
      message:
        'Gagal melakukan login.',
    });
  }
});

// ===============================
// CHANGE PASSWORD
// ===============================

app.post(
  '/api/auth/change-password',
  async (req, res) => {

    try {

      const {
        email,
        oldPassword,
        newPassword,
      } = req.body;

      if (
        !email ||
        !oldPassword ||
        !newPassword
      ) {
        return res.status(400).json({
          message:
            'Data wajib diisi lengkap.',
        });
      }

      if (newPassword.length < 5) {
        return res.status(400).json({
          message:
            'Password baru minimal 5 karakter.',
        });
      }

      const normalizedEmail =
        email.trim().toLowerCase();

      const result =
        await pool.query(
          `
          SELECT *
          FROM users
          WHERE LOWER(email) = LOWER($1)
          `,
          [normalizedEmail]
        );

      if (result.rows.length === 0) {
        return res.status(404).json({
          message:
            'Pengguna tidak ditemukan.',
        });
      }

      const user = result.rows[0];

      const oldHash =
        hashPassword(oldPassword);

      if (oldHash !== user.password) {
        return res.status(401).json({
          message:
            'Password lama salah.',
        });
      }

      const newHash =
        hashPassword(newPassword);

      await pool.query(
        `
        UPDATE users
        SET password = $1
        WHERE id = $2
        `,
        [
          newHash,
          user.id,
        ]
      );

      res.status(200).json({
        message:
          'Password berhasil diubah.',
      });

    } catch (error) {

      console.error(
        'CHANGE PASSWORD ERROR:',
        error
      );

      res.status(500).json({
        message:
          'Gagal mengubah password.',
      });
    }
  }
);

// ===============================
// FORGOT PASSWORD
// ===============================

app.post(
  '/api/auth/forgot-password',
  async (req, res) => {

    try {

      const { email } = req.body;

      if (!email) {
        return res.status(400).json({
          message:
            'Email wajib diisi.',
        });
      }

      const normalizedEmail =
        email.trim().toLowerCase();

      const result =
        await pool.query(
          `
          SELECT *
          FROM users
          WHERE LOWER(email) = LOWER($1)
          `,
          [normalizedEmail]
        );

      if (result.rows.length === 0) {
        return res.status(404).json({
          message:
            'Email tidak ditemukan.',
        });
      }

      const user = result.rows[0];

      await pool.query(
        `
        UPDATE password_reset_tokens
        SET used = TRUE
        WHERE user_id = $1
        AND used = FALSE
        `,
        [user.id]
      );

      const rawToken =
        crypto.randomBytes(32).toString('hex');

      const tokenHash =
        hashResetToken(rawToken);

      const expiresAt =
        new Date(
          Date.now() + 15 * 60 * 1000
        );

      await pool.query(
        `
        INSERT INTO password_reset_tokens (
          id,
          user_id,
          token_hash,
          expires_at
        )
        VALUES ($1, $2, $3, $4)
        `,
        [
          crypto.randomUUID(),
          user.id,
          tokenHash,
          expiresAt,
        ]
      );

      const backendUrl =
        process.env.BACKEND_URL ||
        'https://smart-bin-backend-production-2a34.up.railway.app';

      const resetLink =
        `${backendUrl}/reset-password?token=${rawToken}`;

      try {

        await resend.emails.send({
          from:
            'Smart Bin <onboarding@resend.dev>',

          to: [
            normalizedEmail,
          ],

          subject:
            'Reset Password Smart Bin',

          html: `
            <div style="font-family: Arial, sans-serif;">
              <h2>Reset Password Smart Bin</h2>

              <p>
                Silakan klik tombol berikut
                untuk membuat password baru.
              </p>

              <p>
                <a
                  href="${resetLink}"
                  style="
                    display:inline-block;
                    padding:12px 20px;
                    background:#176B4D;
                    color:white;
                    text-decoration:none;
                    border-radius:8px;
                  "
                >
                  Reset Password
                </a>
              </p>

              <p>
                Link ini berlaku selama
                15 menit.
              </p>
            </div>
          `,
        });

      } catch (emailError) {

        console.error(
          'EMAIL SEND ERROR:',
          emailError
        );

        await pool.query(
          `
          DELETE FROM password_reset_tokens
          WHERE token_hash = $1
          `,
          [tokenHash]
        );

        return res.status(500).json({
          message:
            'Gagal mengirim email reset password.',
        });
      }

      res.status(200).json({
        message:
          'Link reset password telah dikirim ke email.',
      });

    } catch (error) {

      console.error(
        'FORGOT PASSWORD ERROR:',
        error
      );

      res.status(500).json({
        message:
          'Gagal memproses reset password.',
      });
    }
  }
);

// ===============================
// RESET PASSWORD
// ===============================

app.post(
  '/api/auth/reset-password',
  async (req, res) => {

    try {

      const {
        token,
        newPassword,
      } = req.body;

      if (!token || !newPassword) {
        return res.status(400).json({
          message:
            'Token dan password baru wajib diisi.',
        });
      }

      if (newPassword.length < 5) {
        return res.status(400).json({
          message:
            'Password minimal 5 karakter.',
        });
      }

      const tokenHash =
        hashResetToken(token);

      const result =
        await pool.query(
          `
          SELECT *
          FROM password_reset_tokens
          WHERE token_hash = $1
          AND used = FALSE
          AND expires_at > NOW()
          `,
          [tokenHash]
        );

      if (result.rows.length === 0) {
        return res.status(400).json({
          message:
            'Token tidak valid atau sudah kedaluwarsa.',
        });
      }

      const resetToken =
        result.rows[0];

      const newHash =
        hashPassword(newPassword);

      await pool.query(
        `
        UPDATE users
        SET password = $1
        WHERE id = $2
        `,
        [
          newHash,
          resetToken.user_id,
        ]
      );

      await pool.query(
        `
        UPDATE password_reset_tokens
        SET used = TRUE
        WHERE id = $1
        `,
        [resetToken.id]
      );

      res.status(200).json({
        message:
          'Password berhasil direset.',
      });

    } catch (error) {

      console.error(
        'RESET PASSWORD ERROR:',
        error
      );

      res.status(500).json({
        message:
          'Gagal mereset password.',
      });
    }
  }
);

// ===============================
// RESET PASSWORD PAGE
// ===============================

app.get(
  '/reset-password',
  (req, res) => {

    const token =
      req.query.token || '';

    res.send(`
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <meta name="viewport"
          content="width=device-width,
          initial-scale=1.0">

        <title>
          Reset Password Smart Bin
        </title>
      </head>

      <body
        style="
          font-family: Arial;
          max-width: 420px;
          margin: 60px auto;
          padding: 20px;
        "
      >

        <h2>
          Reset Password Smart Bin
        </h2>

        <form id="resetForm">

          <input
            id="password"
            type="password"
            placeholder="Password baru"
            required
            minlength="5"
            style="
              width:100%;
              padding:12px;
              margin:10px 0;
              box-sizing:border-box;
            "
          />

          <button
            type="submit"
            style="
              width:100%;
              padding:12px;
              background:#176B4D;
              color:white;
              border:none;
              border-radius:8px;
            "
          >
            Reset Password
          </button>

        </form>

        <p id="message"></p>

        <script>

          const token =
            ${JSON.stringify(token)};

          document
            .getElementById('resetForm')
            .addEventListener(
              'submit',
              async function(event) {

                event.preventDefault();

                const password =
                  document.getElementById(
                    'password'
                  ).value;

                const response =
                  await fetch(
                    '/api/auth/reset-password',
                    {
                      method: 'POST',

                      headers: {
                        'Content-Type':
                          'application/json'
                      },

                      body: JSON.stringify({
                        token: token,
                        newPassword: password
                      })
                    }
                  );

                const data =
                  await response.json();

                document.getElementById(
                  'message'
                ).textContent =
                  data.message;
              }
            );

        </script>

      </body>
      </html>
    `);
  }
);

// ===============================
// GET SMART BIN
// ===============================

app.get(
  '/api/smart-bin',
  async (req, res) => {

    try {

      const result =
        await pool.query(`
          SELECT *
          FROM smart_bins
          ORDER BY id
        `);

      res.json(result.rows);

    } catch (error) {

      console.error(
        'SMART BIN ERROR:',
        error
      );

      res.status(500).json({
        message:
          'Gagal mengambil data Smart Bin.',
      });
    }
  }
);


// ===============================
// GET RIWAYAT SMART BIN
// ===============================

app.get('/api/smart-bin/:id/history', async (req, res) => {
  try {
    const { id } = req.params;

    // Membatasi jumlah riwayat yang diambil
    const requestedLimit = parseInt(req.query.limit, 10) || 100;
    const limit = Math.min(Math.max(requestedLimit, 1), 500);

    const result = await pool.query(
      `
        SELECT *
        FROM (
          SELECT
            id,
            bin_id,
            fullness,
            weight,
            status,
            recorded_at
          FROM smart_bin_history
          WHERE bin_id = $1
          ORDER BY recorded_at DESC, id DESC
          LIMIT $2
        ) AS history
        ORDER BY recorded_at ASC, id ASC
      `,
      [id, limit]
    );

    return res.status(200).json(result.rows);

  } catch (error) {
    console.error('SMART BIN HISTORY ERROR:', error);

    return res.status(500).json({
      success: false,
      message: 'Gagal mengambil riwayat Smart Bin.',
    });
  }
});


// ===============================
// POST SMART BIN
// ===============================


app.post('/api/smart-bin', async (req, res) => {
  try {
    const {
      id,
      bin_id,
      fullness,
      weight,
      status,
    } = req.body;

    // Mendukung format ID baru dan lama
    const smartBinId = id || bin_id;

    if (
      !smartBinId ||
      fullness === undefined ||
      weight === undefined ||
      !status
    ) {
      return res.status(400).json({
        success: false,
        message: 'Data Smart Bin tidak lengkap.',
      });
    }

    await pool.query(
      `
        INSERT INTO smart_bins (
          id,
          fullness,
          weight,
          status
        )
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (id)
        DO UPDATE SET
          fullness = EXCLUDED.fullness,
          weight = EXCLUDED.weight,
          status = EXCLUDED.status
      `,
      [smartBinId, fullness, weight, status]
    );

    return res.status(200).json({
      success: true,
      message: 'Data Smart Bin berhasil diperbarui.',
      data: {
        id: smartBinId,
        bin_id: smartBinId,
        fullness,
        weight,
        status,
      },
    });

  } catch (error) {
    console.error('SMART BIN POST ERROR:', error);

    return res.status(500).json({
      success: false,
      message: 'Gagal memperbarui data Smart Bin.',
    });
  }
});



// ===============================
// LEGACY SIMULATOR ENDPOINT
// ===============================

app.post('/api/simulator', async (req, res) => {
  try {
    const {
      bin_id,
      id,
      fullness,
      weight,
      status,
    } = req.body;

    const smartBinId = bin_id || id;

    if (
      !smartBinId ||
      fullness === undefined ||
      weight === undefined ||
      !status
    ) {
      return res.status(400).json({
        success: false,
        message: 'Data Smart Bin tidak lengkap.',
      });
    }

    await pool.query(
      `
        INSERT INTO smart_bins (
          id,
          fullness,
          weight,
          status
        )
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (id)
        DO UPDATE SET
          fullness = EXCLUDED.fullness,
          weight = EXCLUDED.weight,
          status = EXCLUDED.status
      `,
      [smartBinId, fullness, weight, status]
    );

    return res.status(200).json({
      success: true,
      message: 'Data simulator diterima.',
    });

  } catch (error) {
    console.error('SIMULATOR ERROR:', error);

    return res.status(500).json({
      success: false,
      message: 'Terjadi kesalahan pada server.',
    });
  }
});

// ===============================
// AUTO UPDATE SMART BIN
// ===============================

// Simulasi SB001
let simulatedSB001Fullness = 0;

// Simulasi SB002
let simulatedSB002Fullness = 60;

// Menentukan status berdasarkan tingkat kepenuhan
function getSimulatedStatus(fullness) {
  if (fullness >= 100) {
    return 'Penuh';
  }

  if (fullness >= 75) {
    return 'Dapat Diangkut';
  }

  return 'Normal';
}


// Menyimpan data simulasi berdasarkan ID Smart Bin
async function saveSimulatedSmartBin(id, fullness) {
  const weight = Number((fullness / 10).toFixed(2));
  const status = getSimulatedStatus(fullness);

  // 1. Simpan atau perbarui data terbaru Smart Bin
  await pool.query(
    `
      INSERT INTO smart_bins (
        id,
        fullness,
        weight,
        status
      )
      VALUES ($1, $2, $3, $4)

      ON CONFLICT (id)
      DO UPDATE SET
        fullness = EXCLUDED.fullness,
        weight = EXCLUDED.weight,
        status = EXCLUDED.status
    `,
    [id, fullness, weight, status]
  );

  // 2. Simpan riwayat setiap pembaruan data
  await pool.query(
    `
      INSERT INTO smart_bin_history (
        bin_id,
        fullness,
        weight,
        status
      )
      VALUES ($1, $2, $3, $4)
    `,
    [id, fullness, weight, status]
  );
}


// Memperbarui kedua Smart Bin
async function updateSmartBinAutomatically() {
  try {
    // Pembaruan SB001
    simulatedSB001Fullness =
      simulatedSB001Fullness >= 100
        ? 5
        : Math.min(simulatedSB001Fullness + 5, 100);

    // Pembaruan SB002
    simulatedSB002Fullness =
      simulatedSB002Fullness >= 100
        ? 30
        : Math.min(simulatedSB002Fullness + 3, 100);

    // Simpan SB001
    await saveSimulatedSmartBin(
      'SB001',
      simulatedSB001Fullness
    );

    // Simpan SB002
    await saveSimulatedSmartBin(
      'SB002',
      simulatedSB002Fullness
    );

    console.log(
      `[AUTO UPDATE] SB001: ${simulatedSB001Fullness}%`
    );

    console.log(
      `[AUTO UPDATE] SB002: ${simulatedSB002Fullness}%`
    );

  } catch (error) {
    console.error(
      'AUTO UPDATE ERROR:',
      error
    );
  }
}
// ===============================
// START SERVER
// ===============================

async function startServer() {
  await initDatabase();

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SERVER BERJALAN DI PORT ${PORT}`);

    // Jalankan simulasi pertama kali
    updateSmartBinAutomatically();

    // Perbarui data setiap 10 detik
    setInterval(updateSmartBinAutomatically, 10000);
  });
}

startServer().catch((error) => {
  console.error('SERVER START ERROR:', error);
  process.exit(1);
});