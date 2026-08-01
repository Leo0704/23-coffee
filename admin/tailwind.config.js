/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          bg: '#FBF7F0',
          main: '#8B5A3C',
          'main-dark': '#6E4527',
          'main-light': '#F6EBDE',
          text: '#2A2A2A',
          'text-2': '#666666',
          'text-3': '#999999',
          border: '#EDE5D8',
          card: '#FCEFD8',
          strawberry: '#D8665F',
          success: '#4F8A5E',
          'success-bg': '#EAF4EC',
          warning: '#C67F2E',
          'warning-bg': '#FCF3E4',
          error: '#C84B4B',
          'error-bg': '#FBE9E9',
        },
        // 直接给一些常用别名（避免每次都写 brand- 前缀）
        'cream-50': '#FDFAF5',
      },
      boxShadow: {
        'brand-sm': '0 1px 2px rgba(139, 90, 60, 0.06)',
        'brand-md': '0 4px 16px rgba(139, 90, 60, 0.08)',
        'brand-lg': '0 12px 40px rgba(139, 90, 60, 0.14)',
        'brand-login': '0 6px 18px rgba(139, 90, 60, 0.35)',
        'brand-logo': '0 3px 10px rgba(139, 90, 60, 0.3)',
      },
      fontFamily: {
        sans: [
          '-apple-system',
          'BlinkMacSystemFont',
          '"PingFang SC"',
          '"Microsoft YaHei"',
          'sans-serif',
        ],
      },
      borderRadius: {
        card: '14px',
        tag: '999px',
      },
    },
  },
  // 动态拼接的类（模板字符串）扫不到，必须手动保留
  safelist: [
    'tag-success',
    'tag-warning',
    'tag-error',
    'tag-gray',
  ],
  plugins: [],
};
