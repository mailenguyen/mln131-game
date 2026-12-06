/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        display: ['"Baloo 2"', '"Be Vietnam Pro"', 'system-ui', 'sans-serif'],
        sans: ['"Be Vietnam Pro"', '"Segoe UI"', 'Roboto', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      colors: {
        duck: { 100: '#FFF1B8', 300: '#FFE45C', 400: '#FFD23F', 500: '#F5B700', 600: '#C98F00' },
        river: { 300: '#6FE3E0', 400: '#39B7D8', 500: '#1E9CC4', 600: '#1379A8', 800: '#0E4A66', 900: '#0B2A3A' },
      },
      keyframes: {
        'fade-in': { from: { opacity: '0' }, to: { opacity: '1' } },
        'pop-in': {
          '0%': { opacity: '0', transform: 'scale(0.92) translateY(12px)' },
          '100%': { opacity: '1', transform: 'scale(1) translateY(0)' },
        },
        'slide-down': { from: { opacity: '0', transform: 'translateY(-14px)' }, to: { opacity: '1', transform: 'translateY(0)' } },
        float: { '0%, 100%': { transform: 'translateY(0)' }, '50%': { transform: 'translateY(-10px)' } },
        'count-pop': {
          '0%': { opacity: '0', transform: 'scale(2.2)' },
          '25%': { opacity: '1', transform: 'scale(1)' },
          '100%': { opacity: '0.85', transform: 'scale(0.9)' },
        },
        'toast-in': { from: { opacity: '0', transform: 'translateY(-10px) scale(0.96)' }, to: { opacity: '1', transform: 'translateY(0) scale(1)' } },
        'speed-lines': { from: { opacity: '0.0' }, '50%': { opacity: '0.5' }, to: { opacity: '0.0' } },
        flash: { '0%': { opacity: '1' }, '100%': { opacity: '0' } },
        // Request #10 — screen-edge flashes (opacity is also driven inline per frame)
        'rocket-flash': { '0%': { opacity: '1', transform: 'scale(1)' }, '100%': { opacity: '0', transform: 'scale(1.04)' } },
        'victim-flash': { '0%': { opacity: '1' }, '100%': { opacity: '0' } },
        'warp-flash': { '0%': { opacity: '1', filter: 'hue-rotate(0deg)' }, '100%': { opacity: '0', filter: 'hue-rotate(60deg)' } },
        'impact-pop': {
          '0%': { opacity: '0', transform: 'translate(-50%, -40%) scale(0.4) rotate(-6deg)' },
          '18%': { opacity: '1', transform: 'translate(-50%, -55%) scale(1.35) rotate(3deg)' },
          '40%': { transform: 'translate(-50%, -60%) scale(1) rotate(0deg)' },
          '100%': { opacity: '0', transform: 'translate(-50%, -120%) scale(0.9)' },
        },
        shimmer: { '0%': { backgroundPosition: '200% 0' }, '100%': { backgroundPosition: '-200% 0' } },
      },
      animation: {
        'fade-in': 'fade-in .35s ease-out both',
        'pop-in': 'pop-in .35s cubic-bezier(.2,.9,.3,1.15) both',
        'slide-down': 'slide-down .3s ease-out both',
        float: 'float 3.2s ease-in-out infinite',
        'count-pop': 'count-pop 1s ease-out both',
        'toast-in': 'toast-in .25s ease-out both',
        'speed-lines': 'speed-lines .5s ease-in-out infinite',
        flash: 'flash .35s ease-out both',
        'rocket-flash': 'rocket-flash .42s ease-out both',
        'victim-flash': 'victim-flash .38s ease-out both',
        'warp-flash': 'warp-flash .7s ease-out both',
        'impact-pop': 'impact-pop 1.1s cubic-bezier(.2,.9,.3,1.2) both',
      },
    },
  },
  plugins: [],
};
