/** The same screens for every scope: one customer, or every customer for the operator. */
export default function CustomerLayout({ children }: { children: React.ReactNode }) {
  return <div className="page">{children}</div>;
}
