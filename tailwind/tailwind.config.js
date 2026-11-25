module.exports = {
  content: [
    '../ipv/templates/**/*.html',
    '../ipv/static/ipv/js/*.js',
  ],
  theme: {
    extend: {
      colors: {
        brandLight: '#ecebfb',
        brandChip: '#e2e0f8',
        brandMuted: '#4a4690',
        brandBg: '#f7f6fe',
        brandDark: '#0a0a12',
        brand: {
          DEFAULT: '#2b1fc4',
          50: '#eff6ff', 100: '#dbeafe', 200: '#bfdbfe', 300: '#93c5fd', 400: '#60a5fa',
          500: '#3b82f6', 600: '#2563eb', 700: '#1d4ed8', 800: '#1e40af', 900: '#1e3a8a', 950: '#172554',
        },
      },
      fontFamily: {
        sans: ['Inter', 'sans-serif'],
        serif: ['Newsreader', 'Georgia', 'serif'],
        mono: ['JetBrains Mono', 'Fira Code', 'Consolas', 'monospace'],
      },
    },
  },
};
