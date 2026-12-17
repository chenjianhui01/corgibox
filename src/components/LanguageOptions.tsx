import { languages } from "../lib/languages";

export function LanguageOptions({ native = false }: { native?: boolean }) {
  return (
    <>
      {languages.map((item) => (
        <option key={item.code} value={item.code}>
          {native && item.label !== item.native
            ? item.label + " · " + item.native
            : item.label}
        </option>
      ))}
    </>
  );
}
