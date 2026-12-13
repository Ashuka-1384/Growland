import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { SUPABASE_URL as CFG_URL, SUPABASE_KEY as CFG_KEY } from './src/config.js';

/**
 * سرعت شروع:
 *  - preconnect به Supabase: DNS/TCP/TLS هم‌زمان با دانلود جاوااسکریپت انجام می‌شود (نه بعد از آن).
 *  - بوت زودهنگام: اگر کاربر قبلاً وارد شده باشد، درخواست app_boot همان لحظه‌ی خواندن HTML شروع می‌شود
 *    (قبل از دانلود و اجرای بسته‌ی React). نتیجه در window.__glBoot می‌ماند و api.boot() آن را یک‌بار مصرف می‌کند.
 *  اگر URL/KEY تنظیم نشده باشد یا هر چیزی خراب شود، اپ مثل قبل خودش درخواست را می‌فرستد.
 */
function supabaseHints(url, key) {
  const ok = !!url && !url.includes('YOUR-PROJECT') && !!key && !key.includes('YOUR-ANON');
  return {
    name: 'growland-supabase-hints',
    transformIndexHtml(html) {
      if (!ok) return html;
      const base = url.replace(/\/$/, '');
      const auth = /^eyJ/.test(key) ? `,Authorization:'Bearer '+K` : '';
      const early = `(function(){try{var u=localStorage.getItem('gl_uid');if(!u||!/^[0-9a-f-]{36}$/i.test(u))return;`
        + `var B=${JSON.stringify(base)},K=${JSON.stringify(key)},t0=Date.now();window.__glBootUid=u;`
        + `window.__glBoot=fetch(B+'/rest/v1/rpc/app_boot',{method:'POST',headers:{apikey:K${auth},'Content-Type':'application/json'},body:JSON.stringify({p_user:u})})`
        + `.then(function(r){return r.ok?r.json().then(function(d){return{d:d,t0:t0,t1:Date.now()}}):null}).catch(function(){return null})}catch(e){}})();`;
      return html.replace(
        '<meta charset="UTF-8" />',
        `<meta charset="UTF-8" />\n    <link rel="preconnect" href="${base}" crossorigin />\n    <script>${early}</script>`,
      );
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const url = env.VITE_SUPABASE_URL || process.env.VITE_SUPABASE_URL || CFG_URL;
  const key = env.VITE_SUPABASE_KEY || process.env.VITE_SUPABASE_KEY || CFG_KEY;
  return {
    plugins: [react(), supabaseHints(url, key)],
    build: {
      target: 'es2020',
      cssMinify: true,
      chunkSizeWarningLimit: 400,
      rollupOptions: {
        output: {
          // کتابخانه‌های سنگین جدا می‌شوند تا بین دیپلوی‌ها کش مرورگر حفظ شود
          manualChunks: {
            react: ['react', 'react-dom'],
            postgrest: ['@supabase/postgrest-js'],
          },
        },
      },
    },
  };
});
