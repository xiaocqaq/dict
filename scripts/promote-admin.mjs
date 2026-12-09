import pg from 'pg';

const username = process.argv[2];
if (!username || process.argv.length !== 3 || !/^[A-Za-z0-9_]{3,32}$/.test(username)) {
  console.error('Usage: node scripts/promote-admin.mjs <username>');
  process.exitCode = 2;
} else if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required');
  process.exitCode = 2;
} else {
  const pool = new pg.Pool({connectionString: process.env.DATABASE_URL, max: 1});
  try {
    const result = await pool.query("UPDATE rootwords_accounts SET role = 'admin', disabled = false WHERE lower(username) = lower($1) RETURNING id", [username]);
    if (!result.rowCount) { console.error('Username account not found'); process.exitCode = 1; }
    else console.log(`Promoted ${username} to admin`);
  } catch { console.error('Admin promotion failed'); process.exitCode = 1; }
  finally { await pool.end(); }
}
