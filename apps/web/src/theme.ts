import { createTheme } from "@mui/material/styles";
import { colorSchemeSelector } from "./appearance.ts";

export const brand = {
  navy: "#102A43",
  oceanBlue: "#2859A5",
  brightBlue: "#2476B5",
  oceanTeal: "#098E9E",
  teal: "#0DB5A4",
  iceBlue: "#EAF4FA",
  midnight: "#101827",
  slate: "#1E293B",
};

const white = "#FFFFFF";
const gradient = `linear-gradient(120deg, ${brand.brightBlue} 0%, ${brand.oceanTeal} 58%, ${brand.teal} 100%)`;
// Preserve the full gradient while keeping white text readable over its brightest stop.
const heroTint = `color-mix(in srgb, ${brand.navy} 42%, transparent)`;
const accents = {
  hero: `linear-gradient(${heroTint}, ${heroTint}), ${gradient}`,
  onHero: white,
  icon: `linear-gradient(145deg, ${brand.brightBlue}, ${brand.teal})`,
  onIcon: "#091C2E",
};

const navigation = {
  sidebarText: "#F2F8FC",
  sidebarMuted: "#AEC5D8",
  sidebarHover: "#1A3C58",
  sidebarSelected: "#214C65",
  sidebarAccent: "#72E6D8",
  sidebarDivider: "#36536B",
};

export const colorSchemes = {
  light: {
    palette: {
      primary: { main: brand.oceanBlue, dark: "#194581", contrastText: white },
      secondary: { main: "#087A77", contrastText: white },
      info: { main: brand.oceanBlue },
      error: { main: "#A12E36" },
      background: { default: "#F4F8FB", paper: white },
      text: { primary: brand.navy, secondary: "#465D72" },
      divider: "#D8E3EC",
      jekro: {
        ...accents,
        ...navigation,
        sidebar: brand.navy,
        focus: "#215CA7",
        welcomeGlow: "#CBEBF0",
        welcomeShadow: "0 24px 90px rgb(16 42 67 / 12%)",
        rowHover: brand.iceBlue,
        approvalSurface: "#EBF6F8",
        tileSurface: "#DAEEF3",
        tileText: "#096C78",
        statusOpen: { dot: "#5C7184", surface: "#EDF2F6", text: "#40566A" },
        statusInProgress: { dot: brand.oceanBlue, surface: "#E7F0FC", text: "#214D89" },
        statusInReview: { dot: "#087B87", surface: "#DFF4F6", text: "#09636E" },
        statusDone: { dot: "#287759", surface: "#E5F4EB", text: "#215F46" },
      },
    },
  },
  dark: {
    palette: {
      primary: { main: "#75DCD5", dark: "#9DECE5", contrastText: brand.midnight },
      secondary: { main: "#8BBEFA", contrastText: brand.midnight },
      info: { main: "#8BBEFA" },
      error: { main: "#FF9BA3" },
      background: { default: brand.midnight, paper: brand.slate },
      text: { primary: "#EFF7FC", secondary: "#B8CADA" },
      divider: "#34465C",
      jekro: {
        ...accents,
        ...navigation,
        sidebar: "#0B1422",
        focus: "#78DCE9",
        welcomeGlow: "#123C50",
        welcomeShadow: "0 24px 90px rgb(3 10 18 / 42%)",
        rowHover: "#25384B",
        approvalSurface: "#1B3947",
        tileSurface: "#234A55",
        tileText: "#87E1D8",
        statusOpen: { dot: "#A6BBCD", surface: "#2D3C50", text: "#CCDCE8" },
        statusInProgress: { dot: "#8BBEFA", surface: "#213E61", text: "#B4D9FF" },
        statusInReview: { dot: "#6DD2E2", surface: "#17474F", text: "#A3E9F1" },
        statusDone: { dot: "#80D6A8", surface: "#214438", text: "#A5E9C3" },
      },
    },
  },
};

declare module "@mui/material/styles" {
  interface Palette {
    jekro: typeof colorSchemes.light.palette.jekro;
  }
  interface PaletteOptions {
    jekro?: Palette["jekro"];
  }
}

export const theme = createTheme({
  colorSchemes,
  cssVariables: { colorSchemeSelector },
  typography: { fontFamily: 'Inter, system-ui, -apple-system, "Segoe UI", sans-serif' },
  shape: { borderRadius: 10 },
  components: {
    MuiButtonBase: {
      styleOverrides: {
        root: {
          "&.Mui-focusVisible": {
            outline: "3px solid var(--mui-palette-jekro-focus)",
            outlineOffset: "3px",
          },
        },
      },
    },
    MuiButton: {
      defaultProps: { disableElevation: true },
      styleOverrides: { root: { textTransform: "none", fontWeight: 700 } },
    },
    MuiDialog: {
      styleOverrides: { paper: { backgroundImage: "none" } },
    },
  },
});
