import { NextRequest, NextResponse } from 'next/server';
import pool from '@/lib/db';
import { verifyAdminToken } from '@/lib/adminAuth';

function authCheck(req: NextRequest) {
  return verifyAdminToken(req.cookies.get('mr_admin')?.value);
}

export async function GET(req: NextRequest) {
  if (!authCheck(req)) return NextResponse.json({ success: false }, { status: 401 });

  const url = new URL(req.url);
  const search = url.searchParams.get('search') || '';
  const pageParam = url.searchParams.get('page');
  const paginate = pageParam !== null;
  const page = Math.max(1, parseInt(pageParam || '1'));
  const LIMIT = 10;
  const offset = (page - 1) * LIMIT;

  try {
    const conds: string[] = [];
    const params: unknown[] = [];

    if (search) {
      params.push(`%${search}%`);
      const i = params.length;
      conds.push(`(slug ILIKE $${i} OR label ILIKE $${i})`);
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const baseSelect = `SELECT id, slug, label, postback_url, is_active, created_at, updated_at FROM campaigns ${where}`;

    if (paginate) {
      const [rows, cnt] = await Promise.all([
        pool.query(`${baseSelect} ORDER BY created_at DESC LIMIT ${LIMIT} OFFSET ${offset}`, params),
        pool.query(`SELECT COUNT(*) FROM campaigns ${where}`, params),
      ]);
      const total = parseInt(cnt.rows[0].count);
      return NextResponse.json({ success: true, data: rows.rows, total, page, totalPages: Math.ceil(total / LIMIT) || 1 });
    } else {
      const res = await pool.query(`${baseSelect} ORDER BY created_at DESC`, params);
      return NextResponse.json({ success: true, data: res.rows });
    }
  } catch (err) {
    console.error('campaigns GET error:', err);
    return NextResponse.json({ success: false, message: 'Server error' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!authCheck(req)) return NextResponse.json({ success: false }, { status: 401 });

  try {
    const { slug, label, postback_url = null, is_active = true } = await req.json();

    if (!slug || !label) {
      return NextResponse.json({ success: false, message: 'slug and label are required' }, { status: 400 });
    }

    const res = await pool.query(
      `INSERT INTO campaigns (slug, label, postback_url, is_active)
       VALUES ($1, $2, $3, $4)
       RETURNING id, slug, label, postback_url, is_active, created_at, updated_at`,
      [slug.toLowerCase().trim(), label.trim(), postback_url?.trim() || null, is_active],
    );

    return NextResponse.json({ success: true, data: res.rows[0] }, { status: 201 });
  } catch (err: unknown) {
    const pgErr = err as { code?: string };
    if (pgErr.code === '23505') {
      return NextResponse.json({ success: false, message: 'Slug already exists' }, { status: 409 });
    }
    console.error('campaigns POST error:', err);
    return NextResponse.json({ success: false, message: 'Server error' }, { status: 500 });
  }
}
