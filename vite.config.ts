import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'icons/apple-touch-icon.png', 'brand/metrick-emblema-320.webp'],
      manifest: {
        name: 'MetriCK',
        short_name: 'MetriCK',
        description: 'Inteligência em cada trajeto: compare tempo e custo total de deslocamento em Taboão da Serra e região.',
        lang: 'pt-BR',
        start_url: '/',
        display: 'standalone',
        background_color: '#101114',
        theme_color: '#101114',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//],
        globPatterns: ['**/*.{js,css,html,svg,png,webp,woff2}'],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        runtimeCaching: [
          {
            // dados públicos de consulta: rede primeiro, cópia local quando offline (com indicação de desatualização na interface)
            urlPattern: ({ url, request }) => url.pathname.startsWith('/api/v1/') && !url.pathname.startsWith('/api/v1/admin') && request.method === 'GET',
            handler: 'NetworkFirst',
            options: { cacheName: 'metrick-api', networkTimeoutSeconds: 8, expiration: { maxEntries: 300, maxAgeSeconds: 7 * 86400 } },
          },
          {
            urlPattern: ({ url }) => url.hostname === 'tiles.openfreemap.org',
            handler: 'CacheFirst',
            options: { cacheName: 'metrick-mapa', expiration: { maxEntries: 2000, maxAgeSeconds: 14 * 86400 }, cacheableResponse: { statuses: [0, 200] } },
          },
        ],
      },
    }),
  ],
  server: { port: 5173, proxy: { '/api': 'http://localhost:3001' } },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
});
