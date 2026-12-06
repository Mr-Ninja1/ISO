import { featurePausedResponse } from "@/lib/featurePausedResponse";

export function GET() {
  return featurePausedResponse("Platform metrics");
}
