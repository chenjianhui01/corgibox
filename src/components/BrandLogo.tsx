import logo from "../assets/corgibox-logo.png";

export function BrandLogo({ small = false }: { small?: boolean }) {
  return (
    <img
      className={small ? "brand-mark small" : "brand-mark"}
      src={logo}
      alt=""
      aria-hidden="true"
    />
  );
}
