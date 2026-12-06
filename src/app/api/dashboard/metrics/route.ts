import { featurePausedResponse } from "@/lib/featurePausedResponse";

export function GET() {
  return featurePausedResponse("Dashboard metrics");
}
