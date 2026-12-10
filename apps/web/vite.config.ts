import InitColorSchemeScript from "@mui/material/InitColorSchemeScript";
import react from "@vitejs/plugin-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { defineConfig } from "vite";
import { appearanceInitProps, colorSchemeSelector } from "./src/appearance.ts";
import { colorSchemes } from "./src/theme.ts";

const proxy = {
  "/api": {
    target: process.env.JEKRO_API_TARGET ?? "http://127.0.0.1:3000",
    rewrite: (path: string) => path.replace(/^\/api(?=\/)/, ""),
  },
};

export default defineConfig({
  plugins: [
    react(),
    {
      name: "jekro-appearance",
      transformIndexHtml(html) {
        // Resolve the saved scheme before React mounts.
        const init = renderToStaticMarkup(createElement(InitColorSchemeScript, appearanceInitProps));
        const light = colorSchemes.light.palette.background.default;
        const dark = colorSchemes.dark.palette.background.default;
        const darkSelector = colorSchemeSelector.replace("%s", "dark");
        const lightSelector = colorSchemeSelector.replace("%s", "light");
        return html.replace("</head>", `${init}<style>
          html {
            --jekro-startup-background: ${light};
            color-scheme: light;
            background: var(--jekro-startup-background);
          }
          html${darkSelector} { --jekro-startup-background: ${dark}; color-scheme: dark; }
          @media (prefers-color-scheme: dark) {
            html:not(${lightSelector}) { --jekro-startup-background: ${dark}; color-scheme: dark; }
          }
        </style></head>`);
      },
    },
  ],
  server: { proxy },
  preview: { proxy },
});
