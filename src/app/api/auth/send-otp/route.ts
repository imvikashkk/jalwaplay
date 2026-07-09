import { NextRequest, NextResponse } from 'next/server';
import pool from '@/lib/db';
import { generateUserToken } from '@/lib/userAuth';

function generateOTP() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

const CLICK_ATTRIBUTION_TTL_MS = 60 * 60 * 48 * 1000; // 48 hours

export async function POST(req: NextRequest) {
  try {
    const { mobile } = await req.json();

    if (!mobile || !/^[6-9]\d{9}$/.test(mobile)) {
      return NextResponse.json({ success: false, message: 'Invalid mobile number' }, { status: 400 });
    }

    // Campaign click data comes from cookies set by middleware when the ?c=&token= link was visited
    const campaignSlug = req.cookies.get('mr_c')?.value || '';
    const clickToken = req.cookies.get('mr_ctoken')?.value || '';

    // Save first-touch attribution (slug + token) for 48 hours
    if (campaignSlug) {
      try {
        await pool.query(
          `INSERT INTO click_attributions (mobile, campaign_slug, token, expires_at)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (mobile) DO UPDATE SET
             campaign_slug = EXCLUDED.campaign_slug,
             token         = EXCLUDED.token,
             expires_at    = EXCLUDED.expires_at`,
          [mobile, campaignSlug, clickToken || null, new Date(Date.now() + CLICK_ATTRIBUTION_TTL_MS)],
        );
      } catch (attrErr) {
        console.error('click_attributions save error:', attrErr);
      }
    }

    // Check if this mobile already has an active subscription
    const subCheck = await pool.query(
      `SELECT s.id, s.end_date FROM subscriptions s
       JOIN users u ON u.id = s.user_id
       WHERE u.mobile = $1 AND s.status = 'active' AND s.end_date > NOW()
       LIMIT 1`,
      [mobile],
    );

    if (subCheck.rows.length > 0) {
      // Subscribed user — send OTP to verify identity
      const otp = generateOTP();
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

      await pool.query(`UPDATE otps SET is_used = true WHERE mobile = $1 AND is_used = false`, [mobile]);
      await pool.query(`INSERT INTO otps (mobile, otp, expires_at) VALUES ($1, $2, $3)`, [mobile, otp, expiresAt]);

      const smsUrl = `https://api.authkey.io/request?authkey=${process.env.OTP_AUTHKEY}&mobile=${mobile}&country_code=91&sid=${process.env.OTP_SID}&otp=${otp}`;
      const smsRes = await fetch(smsUrl);
      if (!smsRes.ok) {
        return NextResponse.json({ success: false, message: 'Failed to send OTP' }, { status: 500 });
      }

      return NextResponse.json({ success: true, isSubscribed: true });
    }

    // Unsubscribed user — upsert user, set auth token, send to subscription page
    const userRes = await pool.query(
      `INSERT INTO users (mobile) VALUES ($1)
       ON CONFLICT (mobile) DO UPDATE SET updated_at = NOW()
       RETURNING id`,
      [mobile],
    );
    const userId: number = userRes.rows[0].id;
    const token = generateUserToken(userId, 60 * 60 * 24 * 3); // 3 days

    const response = NextResponse.json({ success: true, isSubscribed: false });
    response.cookies.set('mr_token', token, {
      path: '/',
      maxAge: 60 * 60 * 24 * 3,
      sameSite: 'lax',
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
    });
    response.cookies.set('mr_has_sub', '0', {
      path: '/',
      maxAge: 60 * 60 * 24 * 3,
      sameSite: 'lax',
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
    });
    return response;
  } catch (err) {
    console.error('send-otp error:', err);
    return NextResponse.json({ success: false, message: 'Server error' }, { status: 500 });
  }
}
