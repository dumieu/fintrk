"use client";

import { StatementUpload } from "@/components/statement-upload";
import { UploadedStatementsList } from "@/components/uploaded-statements-list";
import { AutomationsPanel } from "@/components/automations-panel";
import { motion } from "framer-motion";

export default function UploadPage() {
  return (
    <div className="min-h-[80vh] bg-app-canvas">
      <div className="mx-auto max-w-7xl px-4 py-8">
        <StatementUpload />
        <div className="mx-auto max-w-3xl">
          <UploadedStatementsList />
          <AutomationsPanel />
        </div>

        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.4 }}
          className="mt-12 grid grid-cols-1 gap-4 max-w-3xl mx-auto sm:grid-cols-2 lg:grid-cols-4"
        >
          {[
            {
              title: "Drop anything",
              desc: "PDF, CSV, XLS and XLSX from any bank, as many files at once as you like",
              color: "#0BC18D",
            },
            {
              title: "Only what is new",
              desc: "Drop a statement again anytime. Missing transactions are added, nothing is doubled",
              color: "#2CA2FF",
            },
            {
              title: "Learns your choices",
              desc: "New transactions are named, filed and labeled the way you did it last time",
              color: "#AD74FF",
            },
            {
              title: "Encrypted and kept",
              desc: "Originals are compressed and AES-256 encrypted at rest, viewable anytime",
              color: "#ECAA0B",
            },
          ].map((feature) => (
            <div
              key={feature.title}
              className="rounded-xl border border-chart-border bg-chart-muted p-4"
            >
              <div
                className="w-2 h-2 rounded-full mb-3"
                style={{ backgroundColor: feature.color }}
              />
              <h3 className="text-sm font-semibold text-foreground mb-1">{feature.title}</h3>
              <p className="text-[11px] text-muted-foreground leading-relaxed">{feature.desc}</p>
            </div>
          ))}
        </motion.div>
      </div>
    </div>
  );
}
