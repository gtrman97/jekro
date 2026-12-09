import { IconButton } from "@mui/material";
import { useColorScheme } from "@mui/material/styles";
import DarkModeOutlined from "@mui/icons-material/DarkModeOutlined";
import LightModeOutlined from "@mui/icons-material/LightModeOutlined";

export function AppearanceToggle() {
  const { mode, systemMode, setMode } = useColorScheme();
  const dark = (mode === "system" ? systemMode : mode) === "dark";
  const next = dark ? "light" : "dark";

  return <IconButton
    aria-label="Dark mode"
    aria-pressed={dark}
    title={`Switch to ${next} mode`}
    color="primary"
    onClick={() => setMode(next)}
    sx={{ width: 44, height: 44 }}
  >
    {dark ? <LightModeOutlined fontSize="small" /> : <DarkModeOutlined fontSize="small" />}
  </IconButton>;
}
