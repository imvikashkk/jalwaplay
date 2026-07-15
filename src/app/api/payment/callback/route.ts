import { NextRequest, NextResponse } from 'next/server';
import pool from '@/lib/db';
import { activateSubscription } from '@/lib/activateSubscription';

// GoCart PayIn webhook — called server-to-server once a transaction completes
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const gpTxnId = String(body.txnid ?? '');
    const status = String(body.status ?? '').toLowerCase();
    const amount = parseFloat(body.amount ?? '0') || 0;

    if (!gpTxnId || status !== 'success') {
      return NextResponse.json({ success: false });
    }

    const payRes = await pool.query(
      `SELECT txn_id FROM payments WHERE gp_intent_id = $1`,
      [gpTxnId],
    );
    if (payRes.rows.length === 0) {
      return NextResponse.json({ success: false, message: 'Unknown transaction' });
    }

    await activateSubscription(payRes.rows[0].txn_id, body.bank_ref_num ?? null, body, amount);

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error('payment/callback webhook error:', err);
    return NextResponse.json({ success: false }, { status: 500 });
  }
}
