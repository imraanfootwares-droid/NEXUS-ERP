import { redirect } from "next/navigation";

/** Merged into Customers. Kept so old bookmarks still work. */
export default function Moved() {
  redirect("/platform/settings");
}
