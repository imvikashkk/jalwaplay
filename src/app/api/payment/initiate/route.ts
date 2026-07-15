import { NextRequest, NextResponse } from 'next/server';
import pool from '@/lib/db';
import { verifyUserToken } from '@/lib/userAuth';

export async function POST(req: NextRequest) {
  try {
    const userId = verifyUserToken(req.cookies.get('mr_token')?.value);
    if (!userId)
      return NextResponse.json(
        { success: false, message: 'Unauthorized' },
        { status: 401 },
      );

    const body = await req.json();
    const { planId } = body;
    let campaignSlug: string = req.cookies.get('mr_c')?.value || '';
    let clickToken: string = req.cookies.get('mr_ctoken')?.value || '';

    if (!planId) {
      return NextResponse.json(
        { success: false, message: 'planId required' },
        { status: 400 },
      );
    }

    const [planRes, userRes] = await Promise.all([
      pool.query(
        `SELECT id, name, price FROM plans WHERE id = $1 AND is_active = true`,
        [planId],
      ),
      pool.query(`SELECT id, mobile FROM users WHERE id = $1`, [userId]),
    ]);

    if (planRes.rows.length === 0)
      return NextResponse.json(
        { success: false, message: 'Plan not found' },
        { status: 404 },
      );
    if (userRes.rows.length === 0)
      return NextResponse.json(
        { success: false, message: 'User not found' },
        { status: 404 },
      );

    const plan = planRes.rows[0];
    const user = userRes.rows[0];

    // Fallback to stored first-touch attribution if current request has no campaign cookie
    if (!campaignSlug && user.mobile) {
      const attrRes = await pool.query(
        `SELECT campaign_slug, token FROM click_attributions WHERE mobile = $1 AND expires_at > NOW()`,
        [user.mobile],
      );
      if (attrRes.rows.length > 0) {
        const attr = attrRes.rows[0];
        campaignSlug = attr.campaign_slug || campaignSlug;
        clickToken = attr.token || clickToken;
      }
    }

    const txnId = `MR${Date.now()}${userId}`;
    const accessKey = process.env.GOCART_ACCESS_KEY!;
    const secretKey = process.env.GOCART_SECRET_KEY!;

    const gpRes = await fetch('https://app.genzdeal.com/payin/intent/', {
      method: 'POST',
      headers: {
        AccessKey: accessKey,
        SecretKey: secretKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        customer_name: `User${userId}`,
        amount: plan.price,
        mobile: user.mobile,
        email: `${user.mobile}@jalwaplay.com`,
        device_info: req.headers.get('user-agent') ?? '',
        payin_ref: txnId,
      }),
    });

    const gpData = await gpRes.json();
    console.log('GoCart PayIn response:', gpRes.status, JSON.stringify(gpData));

    const intentUrl = gpData.details?.intent_url;
    const gpIntentId = gpData.details?.txnid ?? null;

    if (gpData.error || !intentUrl) {
      const gpMessage =
        typeof gpData.message === 'string'
          ? gpData.message.replace(/<[^>]+>/g, '').replace(/#~#/g, ' ')
          : 'Payment init failed';

      return NextResponse.json(
        {
          success: false,
          message: gpMessage,
        },
        { status: 400 },
      );
    }

    // GoCart returns a UPI intent link; the same value doubles as the QR payload
    const qrString = intentUrl;
    const qrCode = null;

    const insertRes = await pool.query(
      `INSERT INTO payments (user_id, plan_id, txn_id, amount, status, campaign_slug, gp_intent_id)
       VALUES ($1,$2,$3,$4,'pending',$5,$6)
       RETURNING id`,
      [
        userId,
        planId,
        txnId,
        plan.price,
        campaignSlug || null,
        gpIntentId,
      ],
    );

    await pool.query(
      `INSERT INTO payment_postbacks (payment_id, click_token) VALUES ($1, $2)`,
      [insertRes.rows[0].id, clickToken || null],
    );

    return NextResponse.json({
      success: true,
      data: {
        txnId,
        paymentUrl: intentUrl,
        qrCode,
        qrString: qrString ?? null,
        amount: plan.price,
        expiresAt: null,
      },
    });
  } catch (err) {
    console.error('payment/initiate error:', err);
    return NextResponse.json(
      { success: false, message: 'Server error' },
      { status: 500 },
    );
  }
}
