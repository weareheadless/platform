import { redirect } from "next/navigation";

export default async function CustomerIndex({ params }: { params: Promise<{ customerId: string }> }) {
  const { customerId } = await params;
  redirect(`/c/${customerId}/overview`);
}
