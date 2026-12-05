import { SectionNav } from "@/components/section-nav";

/** The same screens for every scope: one customer, or every customer for the operator. */
export default async function CustomerLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ customerId: string }>;
}) {
  const { customerId } = await params;
  return (
    <>
      <SectionNav customerId={customerId} />
      <div className="page">{children}</div>
    </>
  );
}
