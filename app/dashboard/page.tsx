import { redirect } from "next/navigation";
import { currentUser, publicUser } from "@/lib/auth";
import DashboardClient from "./DashboardClient";

export default async function DashboardPage() {
  const user = await currentUser();
  if (!user) redirect("/login");
  return <DashboardClient initialUser={publicUser(user)} />;
}
