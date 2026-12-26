// Kept free of zod so the player can import it without the schema library.
/** Font choices for element text: 'video' follows the player theme. */
export const ELEMENT_FONTS = {
  video: '',
  sans: 'system-ui,-apple-system,"Segoe UI",Roboto,sans-serif',
  serif: 'Georgia,"Times New Roman",serif',
  mono: 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace',
  rounded: 'ui-rounded,"SF Pro Rounded","Nunito","Varela Round",system-ui,sans-serif',
  condensed: '"Arial Narrow","Roboto Condensed","Helvetica Neue",Arial,sans-serif',
  arial: 'Arial,Helvetica,sans-serif',
  verdana: 'Verdana,Geneva,sans-serif',
  trebuchet: '"Trebuchet MS",Tahoma,sans-serif',
  georgia: 'Georgia,serif',
  times: '"Times New Roman",Times,serif',
  courier: '"Courier New",Courier,monospace',
} as const;
export type ElementFont = keyof typeof ELEMENT_FONTS;
