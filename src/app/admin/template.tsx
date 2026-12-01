// Motion v2: every admin page eases in on navigation (opacity only, see
// motion-v2.css). Inert unless the layout sets data-motion="v2".
export default function Template({ children }: { children: React.ReactNode }) {
  return <div className="page-v2">{children}</div>;
}
