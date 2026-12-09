import GlobalStyles from "@mui/material/GlobalStyles";
import { ThemeProvider } from "@mui/material/styles";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { App } from "./App.tsx";
import { appearanceInitProps, appearanceStorage } from "./appearance.ts";
import { theme } from "./theme.ts";
import "./styles.css";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const root = document.getElementById("root");
if (!root) throw new Error("Missing application root");

createRoot(root).render(
  <ThemeProvider
    theme={theme}
    defaultMode={appearanceInitProps.defaultMode}
    modeStorageKey={appearanceInitProps.modeStorageKey}
    colorSchemeStorageKey={appearanceInitProps.colorSchemeStorageKey}
    storageManager={appearanceStorage}
    disableTransitionOnChange
    noSsr
  >
    <GlobalStyles styles={{ ":root": { fontFamily: theme.typography.fontFamily } }} />
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </ThemeProvider>,
);
