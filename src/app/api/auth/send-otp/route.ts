import { NextRequest, NextResponse } from 'next/server';
import pool from '@/lib/db';
import { generateUserToken } from '@/lib/userAuth';

const CLICK_ATTRIBUTION_TTL_MS = 60 * 60 * 48 * 1000; // 48 hours
const DEFAULT_SECS = 60 * 60 * 24 * 3; // 3 days if no subscription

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
      `SELECT s.id,
              GREATEST(EXTRACT(EPOCH FROM (s.end_date - NOW()))::int, 60) AS secs_left
       FROM subscriptions s
       JOIN users u ON u.id = s.user_id
       WHERE u.mobile = $1 AND s.status = 'active' AND s.end_date > NOW()
       ORDER BY s.end_date DESC LIMIT 1`,
      [mobile],
    );

    const hasActiveSub = subCheck.rows.length > 0;
    const secsLeft = hasActiveSub ? subCheck.rows[0].secs_left : DEFAULT_SECS;

    // Upsert user and log them straight in — no OTP step
    const userRes = await pool.query(
      `INSERT INTO users (mobile) VALUES ($1)
       ON CONFLICT (mobile) DO UPDATE SET updated_at = NOW()
       RETURNING id`,
      [mobile],
    );
    const userId: number = userRes.rows[0].id;
    const token = generateUserToken(userId, secsLeft);

    const response = NextResponse.json({ success: true, isSubscribed: hasActiveSub });
    response.cookies.set('mr_token', token, {
      path: '/',
      maxAge: secsLeft,
      sameSite: 'lax',
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
    });
    response.cookies.set('mr_has_sub', hasActiveSub ? '1' : '0', {
      path: '/',
      maxAge: secsLeft,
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
