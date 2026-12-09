export function Brand() {
  return <div className="brand">
    <img
      className="brand-icon"
      src={`${import.meta.env.BASE_URL}assets/jekro-mark.svg`}
      alt=""
      width={35}
      height={35}
    />
    Jekro
  </div>;
}
