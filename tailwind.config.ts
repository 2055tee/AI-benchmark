import type { Config } from "tailwindcss";
const config: Config = {
  darkMode: "class",
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        bg: "#0a0b0f",
        panel: "#12141b",
        panel2: "#181b24",
        line: "#262a36",
        muted: "#9aa3b5",
        accent: "#f5a524",
        openai: "#10a37f",
        claude: "#d97757",
        gemini: "#4285f4",
      },
      fontFamily: { sans: ["Inter", "system-ui", "sans-serif"] },
    },
  },
  plugins: [],
};
export default config;
