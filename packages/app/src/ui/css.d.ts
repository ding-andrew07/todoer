import 'react';

declare module 'react' {
  /** Custom properties are allowed in style. */
  interface CSSProperties {
    [property: `--${string}`]: string | number | undefined;
  }
}
