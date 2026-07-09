import { NextRequest, NextResponse } from 'next/server';
import pool from '@/lib/db';
import { verifyAdminToken } from '@/lib/adminAuth';

function authCheck(req: NextRequest) {
  return verifyAdminToken(req.cookies.get('mr_admin')?.value);
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!authCheck(req)) return NextResponse.json({ success: false }, { status: 401 });

  try {
    const { id } = await params;
    const { slug, label, postback_url = null, is_active = true } = await req.json();

    if (!slug || !label) {
      return NextResponse.json({ success: false, message: 'slug and label are required' }, { status: 400 });
    }

    const res = await pool.query(
      `UPDATE campaigns SET slug=$1, label=$2, postback_url=$3, is_active=$4, updated_at=NOW()
       WHERE id=$5
       RETURNING id, slug, label, postback_url, is_active, created_at, updated_at`,
      [slug.toLowerCase().trim(), label.trim(), postback_url?.trim() || null, is_active, id],
    );

    if (res.rows.length === 0) {
      return NextResponse.json({ success: false, message: 'Campaign not found' }, { status: 404 });
    }

    return NextResponse.json({ success: true, data: res.rows[0] });
  } catch (err: unknown) {
    const pgErr = err as { code?: string };
    if (pgErr.code === '23505') {
      return NextResponse.json({ success: false, message: 'Slug already exists' }, { status: 409 });
    }
    console.error('campaigns PUT error:', err);
    return NextResponse.json({ success: false, message: 'Server error' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!authCheck(req)) return NextResponse.json({ success: false }, { status: 401 });

  try {
    const { id } = await params;
    const res = await pool.query(`DELETE FROM campaigns WHERE id=$1 RETURNING id`, [id]);

    if (res.rows.length === 0) {
      return NextResponse.json({ success: false, message: 'Campaign not found' }, { status: 404 });
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error('campaigns DELETE error:', err);
    return NextResponse.json({ success: false, message: 'Server error' }, { status: 500 });
  }
}
