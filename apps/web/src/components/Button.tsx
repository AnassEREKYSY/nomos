import type { ButtonHTMLAttributes } from "react";
import styles from "./Button.module.css";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "quiet";
  full?: boolean;
}

export function Button({
  variant = "primary",
  full = false,
  className,
  type = "button",
  ...props
}: ButtonProps) {
  const classes = [styles.button, styles[variant], full ? styles.full : "", className ?? ""].join(" ");
  return <button type={type} className={classes} {...props} />;
}
