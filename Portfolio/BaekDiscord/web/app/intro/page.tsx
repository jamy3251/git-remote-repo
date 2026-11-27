import { redirect } from "next/navigation";

/** The introduction is the first page now; old links keep working. */
export default function Intro() {
  redirect("/");
}
