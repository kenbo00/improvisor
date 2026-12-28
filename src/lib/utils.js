/**
 * Class-name helper used by every UI component.
 *
 * clsx builds the conditional list, twMerge then drops earlier utilities that a
 * later one overrides — without that, a `className` prop could not beat a
 * component's own default padding or colour.
 */
import { clsx } from "clsx"
import { twMerge } from "tailwind-merge"

/** Joins class names, letting the last conflicting utility win. */
export function cn(...inputs) {
  return twMerge(clsx(inputs))
}