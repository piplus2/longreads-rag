import { useCallback, useEffect, useState } from "react";

// Light/dark theme. index.html applies the theme before React loads (no flash);
// this hook keeps <html data-theme> in sync afterwards. Until the user picks a
// theme, it follows the operating system setting.

export const THEME_KEY = "longread_rag_theme";
const darkQuery = () => window.matchMedia("(prefers-color-scheme: dark)");

function storedTheme() {
  try {
    const t = localStorage.getItem(THEME_KEY);
    return t === "light" || t === "dark" ? t : null;
  } catch {
    return null;
  }
}

export function useTheme() {
  const [theme, setTheme] = useState(
    () =>
      document.documentElement.dataset.theme ||
      storedTheme() ||
      (darkQuery().matches ? "dark" : "light"),
  );

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  // Follow OS changes only while the user hasn't chosen explicitly.
  useEffect(() => {
    const query = darkQuery();
    const onChange = (e) => {
      if (!storedTheme()) setTheme(e.matches ? "dark" : "light");
    };
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  const chooseTheme = useCallback((next) => {
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // storage unavailable: the choice lasts for this page view
    }
    setTheme(next);
  }, []);

  return [theme, chooseTheme];
}
