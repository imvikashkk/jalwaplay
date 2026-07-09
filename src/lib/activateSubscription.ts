import pool from './db';
import { generateUserToken } from './userAuth';

async function resolveCampaign(campaignSlug: string): Promise<{ postbackUrl: string } | null> {
  if (!campaignSlug) return null;
  const res = await pool.query(
    `SELECT postback_url FROM campaigns WHERE slug = $1 AND is_active = true`,
    [campaignSlug],
  );
  if (res.rows.length === 0 || !res.rows[0].postback_url) return null;
  return { postbackUrl: res.rows[0].postback_url };
}

function fillMacros(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key) => (key in values ? encodeURIComponent(values[key]) : match));
}

async function sendPostback(postbackUrl: string, values: Record<string, string>): Promise<string | null> {
  try {
    const url = fillMacros(postbackUrl, values);
    const response = await fetch(url, { method: 'GET' });
    if (!response.ok) return `Postback HTTP ${response.status}`;
    return null;
  } catch (err) {
    console.error('Postback error:', err);
    return String(err);
  }
}

export async function activateSubscription(
  txnId: string,
  gpTxnId: string | null,
  rawData: object,
  amount: number,
): Promise<{ freshToken: string; newEndDate: Date; alreadyProcessed?: boolean } | null> {
  const payRes = await pool.query(
    `SELECT id, user_id, plan_id, status, campaign_slug, amount
     FROM payments WHERE txn_id = $1`,
    [txnId],
  );
  if (payRes.rows.length === 0) return null;
  const pay = payRes.rows[0];

  const userRes = await pool.query(`SELECT id, mobile FROM users WHERE id = $1`, [pay.user_id]);
  const user = userRes.rows[0];

  const makeToken = (endDate: Date) => {
    if (!user) return '';
    const secsLeft = Math.max(60, Math.ceil((endDate.getTime() - Date.now()) / 1000));
    return generateUserToken(user.id, secsLeft);
  };

  if (pay.status === 'success') {
    // Already processed — look up existing subscription end_date for token
    const existing = await pool.query(
      `SELECT end_date FROM subscriptions WHERE user_id=$1 AND status='active' AND end_date > NOW() ORDER BY end_date DESC LIMIT 1`,
      [pay.user_id],
    );
    const endDate = existing.rows.length > 0 ? new Date(existing.rows[0].end_date) : new Date(Date.now() + 60000);
    return { freshToken: makeToken(endDate), newEndDate: endDate, alreadyProcessed: true };
  }

  const planRes = await pool.query(`SELECT duration_days FROM plans WHERE id = $1`, [pay.plan_id]);
  if (planRes.rows.length === 0) return null;
  const { duration_days } = planRes.rows[0];

  const client = await pool.connect();
  let newEndDate: Date = new Date();
  let paymentId: number | null = null;

  try {
    await client.query('BEGIN');

    const updateRes = await client.query(
      `UPDATE payments SET status='success', gateway_txn_id=$1, gateway_response=$2, updated_at=NOW()
       WHERE txn_id=$3 AND status='pending'
       RETURNING id`,
      [gpTxnId, JSON.stringify(rawData), txnId],
    );

    if (updateRes.rowCount === 0) {
      await client.query('ROLLBACK');
      client.release();
      const existing = await pool.query(
        `SELECT end_date FROM subscriptions WHERE user_id=$1 AND status='active' AND end_date > NOW() ORDER BY end_date DESC LIMIT 1`,
        [pay.user_id],
      );
      const endDate = existing.rows.length > 0 ? new Date(existing.rows[0].end_date) : new Date(Date.now() + 60000);
      return { freshToken: makeToken(endDate), newEndDate: endDate, alreadyProcessed: true };
    }

    paymentId = updateRes.rows[0].id;

    const existingRes = await client.query(
      `SELECT end_date FROM subscriptions
       WHERE user_id=$1 AND status='active' AND end_date > NOW()
       ORDER BY end_date DESC LIMIT 1`,
      [pay.user_id],
    );

    const baseDate = existingRes.rows.length > 0
      ? new Date(existingRes.rows[0].end_date)
      : new Date();

    newEndDate = new Date(baseDate);
    newEndDate.setDate(newEndDate.getDate() + duration_days);

    await client.query(
      `UPDATE subscriptions SET status='cancelled' WHERE user_id=$1 AND status='active'`,
      [pay.user_id],
    );
    await client.query(
      `INSERT INTO subscriptions (user_id, plan_id, end_date, status, payment_id) VALUES ($1,$2,$3,'active',$4)`,
      [pay.user_id, pay.plan_id, newEndDate, paymentId],
    );

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    client.release();
    throw err;
  }
  client.release();

  if (paymentId) {
    const campaign = await resolveCampaign(pay.campaign_slug ?? '');
    if (campaign) {
      const pbRes = await pool.query(`SELECT click_token FROM payment_postbacks WHERE payment_id = $1`, [paymentId]);
      const clickToken = pbRes.rows[0]?.click_token ?? '';

      const postbackError = await sendPostback(campaign.postbackUrl, {
        token: clickToken,
        c: pay.campaign_slug ?? '',
        status: 'success',
        amount: String(amount || parseFloat(pay.amount) || 0),
        order_id: txnId,
      });

      await pool.query(
        `INSERT INTO payment_postbacks (payment_id, click_token, postback_sent, postback_error)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (payment_id) DO UPDATE SET
           postback_sent  = EXCLUDED.postback_sent,
           postback_error = EXCLUDED.postback_error,
           updated_at     = NOW()`,
        [paymentId, clickToken || null, postbackError === null, postbackError],
      );
    }

    // Attribution used — remove from click_attributions so next visit tracks fresh
    if (user?.mobile) {
      await pool.query(`DELETE FROM click_attributions WHERE mobile = $1`, [user.mobile]).catch(() => {});
    }
  }

  return { freshToken: makeToken(newEndDate), newEndDate };
}
