import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/login', '/portal', '/portal/track'],
        disallow: [
          '/api/',
          '/dashboard',
          '/incidents',
          '/signals',
          '/intelligence',
          '/inventory',
          '/suppliers',
          '/users',
          '/settings',
          '/scout',
          '/resolve',
          '/brief',
          '/radar',
          '/replay',
          '/ingestion',
          '/store-qr',
          '/workload',
          '/notifications',
          '/model',
          '/qr/',
        ],
      },
    ],
  };
}
