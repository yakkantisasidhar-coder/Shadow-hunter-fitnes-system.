/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        primary: {
          DEFAULT: '#0878F9',
          hover: '#0666D6',
          light: '#3B95FF',
          50: '#F3F7FF',
          100: '#E5EEFF',
          200: '#C7DCFF',
          300: '#94BDFF',
          400: '#559BFF',
          500: '#0878F9',
          600: '#0666D6',
          700: '#0550AD',
          800: '#10294D',
          900: '#101C32',
        },
        secondary: '#10294D',
        surface: {
          light: '#F3F7FF',
          dark: '#0C1628',
          secondaryDark: '#10294D',
          cardLight: '#FFFFFF',
          cardDark: '#11203A',
          elevatedDark: '#162947',
          borderLight: '#E2E8F5',
          borderDark: '#1E3459',
          mutedLight: '#5B6B82',
          mutedDark: '#94A6C2',
          textSecondaryDark: '#C4D1E6',
        },
        textPrimary: {
          light: '#101C32',
          dark: '#FFFFFF',
        },
        textSecondary: {
          light: '#5B6B82',
          dark: '#C4D1E6',
        },
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'Roboto', 'sans-serif'],
        heading: ['Space Grotesk', 'Inter', 'system-ui', 'sans-serif'],
        display: ['Sora', 'Space Grotesk', 'system-ui', 'sans-serif'],
        ui: ['Manrope', 'Inter', 'system-ui', 'sans-serif'],
        stat: ['Rajdhani', 'Sora', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'Monaco', 'Consolas', 'monospace'],
      },
      boxShadow: {
        soft: '0 4px 20px -4px rgba(16, 41, 77, 0.08)',
        card: '0 2px 12px -2px rgba(16, 41, 77, 0.06)',
        blue: '0 8px 24px -6px rgba(8, 120, 249, 0.35)',
        'blue-sm': '0 4px 12px -3px rgba(8, 120, 249, 0.28)',
        elevated: '0 18px 40px -16px rgba(16, 41, 77, 0.16)',
      },
      keyframes: {
        shEnter: {
          '0%': { opacity: '0', transform: 'translateY(8px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        shScale: {
          '0%': { opacity: '0', transform: 'scale(0.97)' },
          '100%': { opacity: '1', transform: 'scale(1)' },
        },
        shSlideUp: {
          '0%': { opacity: '0', transform: 'translateY(14px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
      },
      animation: {
        'sh-enter': 'shEnter 0.3s cubic-bezier(0.22, 1, 0.36, 1) both',
        'sh-scale': 'shScale 0.22s cubic-bezier(0.22, 1, 0.36, 1) both',
        'sh-slide-up': 'shSlideUp 0.35s cubic-bezier(0.22, 1, 0.36, 1) both',
      },
    },
  },
  plugins: [],
}
