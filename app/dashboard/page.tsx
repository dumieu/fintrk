"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { readLastPage } from "@/lib/device-memory";

export default function DashboardPage() {
  const router = useRouter();
  useEffect(() => {
    router.replace(readLastPage());
  }, [router]);
  return null;
}
