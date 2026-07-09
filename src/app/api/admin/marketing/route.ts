import { verifyAdminToken } from '@/lib/adminAuth';
import { NextRequest, NextResponse } from 'next/server';
import pool from '@/lib/db';

export async function GET(req: NextRequest) {
  if (!verifyAdminToken(req.cookies.get('mr_admin')?.value)) return NextResponse.json({ success: false }, { status: 401 });

  const url        = new URL(req.url);
  const from       = url.searchParams.get('from')        || '';
  const to         = url.searchParams.get('to')          || '';
  const slugSearch = url.searchParams.get('slug_search')  || '';

  // Date-range conditions
  const datePayConds: string[] = [];
  if (from) datePayConds.push(`(pay.created_at AT TIME ZONE 'Asia/Kolkata')::date >= '${from}'::date`);
  if (to)   datePayConds.push(`(pay.created_at AT TIME ZONE 'Asia/Kolkata')::date <= '${to}'::date`);

  const joinFilter = [`pay.status = 'success'`, ...datePayConds].filter(Boolean).join(' AND ');

  // Campaign-level filters
  const campaignFilters: string[] = [];
  if (slugSearch) campaignFilters.push(`cm.slug ILIKE '%${slugSearch.replace(/'/g, "''")}%'`);
  const campaignWhere = campaignFilters.length ? `AND ${campaignFilters.join(' AND ')}` : '';

  // Payment-level WHERE (for overview — qualified, joins payment_postbacks)
  const overviewConds: string[] = [`payments.status = 'success'`];
  if (from) overviewConds.push(`(payments.created_at AT TIME ZONE 'Asia/Kolkata')::date >= '${from}'::date`);
  if (to)   overviewConds.push(`(payments.created_at AT TIME ZONE 'Asia/Kolkata')::date <= '${to}'::date`);
  if (slugSearch) overviewConds.push(`payments.campaign_slug ILIKE '%${slugSearch.replace(/'/g, "''")}%'`);
  const overviewWhere = overviewConds.join(' AND ');

  try {
    const [overviewRes, byCampaignRes] = await Promise.all([
      pool.query(`
        SELECT
          COUNT(*)                                                                                      AS total_purchases,
          COUNT(*) FILTER (WHERE pb.postback_sent = true)                                                AS postback_sent,
          COUNT(*) FILTER (WHERE COALESCE(pb.postback_sent, false) = false AND payments.campaign_slug IS NOT NULL) AS postback_issues,
          COUNT(*) FILTER (WHERE payments.campaign_slug IS NULL)                                         AS organic
        FROM payments
        LEFT JOIN payment_postbacks pb ON pb.payment_id = payments.id
        WHERE ${overviewWhere}
      `),
      pool.query(`
        SELECT
          cm.id,
          cm.slug,
          cm.label,
          cm.postback_url,
          cm.is_active,
          COUNT(pay.id)                                                  AS purchases,
          COUNT(pay.id) FILTER (WHERE pb.postback_sent = true)           AS postback_sent,
          COUNT(pay.id) FILTER (WHERE COALESCE(pb.postback_sent, false) = false) AS postback_issues
        FROM campaigns cm
        LEFT JOIN payments pay ON pay.campaign_slug = cm.slug AND ${joinFilter}
        LEFT JOIN payment_postbacks pb ON pb.payment_id = pay.id
        WHERE 1=1 ${campaignWhere}
        GROUP BY cm.id, cm.slug, cm.label, cm.postback_url, cm.is_active
        ORDER BY purchases DESC
      `),
    ]);

    return NextResponse.json({
      success:      true,
      overview:     overviewRes.rows[0],
      by_campaign:  byCampaignRes.rows,
    });
  } catch (err) {
    console.error('marketing stats error:', err);
    return NextResponse.json({ success: false, message: 'Server error' }, { status: 500 });
  }
}
