import { TEMPLATE_CSV } from '@/lib/csv';
export const dynamic = 'force-static';
export function GET() {
  return new Response(TEMPLATE_CSV, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="rivet-feedback-template.csv"' } });
}
