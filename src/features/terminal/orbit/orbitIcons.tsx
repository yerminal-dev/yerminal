import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

function Svg({ children, className, ...rest }: IconProps) {
  return <svg {...rest} viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" className={"orbit-icon" + (className ? ` ${className}` : "")}>{children}</svg>;
}

export function PauseIcon(props: IconProps) {
  return <Svg {...props} fill="currentColor" stroke="none"><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></Svg>;
}

export function PlayArrowIcon(props: IconProps) {
  return <Svg {...props} fill="currentColor" stroke="none"><path d="M8 5v14l11-7z" /></Svg>;
}

export function NorthEastIcon(props: IconProps) {
  return <Svg {...props}><path d="M7 17 17 7M9 7h8v8" /></Svg>;
}

export function SouthWestIcon(props: IconProps) {
  return <Svg {...props}><path d="M17 7 7 17M15 17H7V9" /></Svg>;
}

export function DockToTopIcon(props: IconProps) {
  return <Svg {...props}><rect x="4" y="4" width="16" height="16" rx="2" /><rect x="7" y="7" width="10" height="3.5" rx="0.8" fill="currentColor" stroke="none" /></Svg>;
}

export function OpenFullscreenIcon(props: IconProps) {
  return <Svg {...props}><path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7" /></Svg>;
}

export function CloseFullscreenIcon(props: IconProps) {
  return <Svg {...props}><path d="M9 4v5H4M15 20v-5h5M20 9h-5V4M4 15h5v5" /></Svg>;
}

export function ArrowUpwardIcon(props: IconProps) {
  return <Svg {...props}><path d="M12 20V4M5 11l7-7 7 7" /></Svg>;
}

export function SubdirectoryArrowRightIcon(props: IconProps) {
  return <Svg {...props}><path d="M5 4v9a3 3 0 0 0 3 3h10M14 12l4 4-4 4" /></Svg>;
}

export function PencilIcon(props: IconProps) {
  return <Svg {...props}><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></Svg>;
}
