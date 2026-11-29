/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        primaryBg: '#0A0B0E',
        secondaryBg: '#12141B',
        cardBg: '#161922',
        accent: '#D4AF37',
        accentLight: '#E8C864',
        accentChampagne: '#F3E5AB',
        accentBronze: '#9E7D20',
        secondaryAccent: '#9CA3AF',
        textPrimary: '#F3F4F6',
        textSecondary: '#9CA3AF',
        success: '#10B981',
      },
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', '"DM Sans"', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
    },
  },
  plugins: [],
};
