import type { ButtonHTMLAttributes } from "react";
import { cx } from "./cx.ts";
import styles from "./Button.module.css";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement>;

/** Class of the primary button, for router links that act as the view's primary action. */
export const buttonClassName = styles.button ?? "";
/** Class of a text button, for router links styled as one. */
export const textButtonClassName = styles.text ?? "";

/** The one primary action of a view: filled, top right. */
export function Button({ className, type = "button", ...rest }: ButtonProps) {
  return <button {...rest} type={type} className={cx(buttonClassName, className)} />;
}

/** Every other action: text with a 2px underline. */
export function TextButton({ className, type = "button", ...rest }: ButtonProps) {
  return <button {...rest} type={type} className={cx(textButtonClassName, className)} />;
}
