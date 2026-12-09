import { useColorScheme } from "@mui/material/styles";

export function Brand() {
  const { mode, systemMode } = useColorScheme();
  const dark = (mode === "system" ? systemMode : mode) === "dark";
  const mark = dark ? "jekro-mark-dark.svg" : "jekro-mark.svg";

  return <div className="brand">
    <img
      className="brand-icon"
      data-dark={dark || undefined}
      src={`${import.meta.env.BASE_URL}assets/${mark}`}
      alt=""
      width={35}
      height={35}
    />
    Jekro
  </div>;
}
