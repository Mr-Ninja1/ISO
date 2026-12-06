import { featurePausedResponse } from "@/lib/featurePausedResponse";

export function POST() {
  return featurePausedResponse("Push diagnostics");
}
