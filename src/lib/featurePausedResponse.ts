import { NextResponse } from "next/server";

export function featurePausedResponse(feature: string) {
  return NextResponse.json(
    { error: `${feature} is paused while ISO Pro focuses on forms and saved submissions.`, code: "FEATURE_PAUSED" },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}
