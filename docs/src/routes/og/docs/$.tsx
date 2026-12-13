import { createFileRoute } from "@tanstack/react-router";
import { ImageResponse } from "takumi-js/response";
import { Logo } from "@/components/logo";
import { source } from "@/lib/source";

export const Route = createFileRoute("/og/docs/$")({
  server: {
    handlers: {
      GET: ({ params }) => {
        const slugs = (params._splat?.split("/") ?? []).filter((v) => v.length > 0).slice(0, -1);
        const page = source.getPage(slugs);
        if (!page) return new Response(undefined, { status: 404 });

        return new ImageResponse(
          <OGImage title={page.data.title} description={page.data.description} />,
          { width: 1200, height: 630, format: "webp" },
        );
      },
    },
  },
});

function OGImage({ title, description }: { title: string; description?: string }) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        width: "100%",
        height: "100%",
        padding: "72px 80px",
        backgroundColor: "#0a0a0a",
        color: "#fafafa",
      }}
    >
      <Logo width={300} height={50} fill="#fafafa" />
      <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
        <p
          style={{
            margin: 0,
            fontSize: "80px",
            fontWeight: 600,
            letterSpacing: "-0.03em",
            lineHeight: 1.05,
          }}
        >
          {title}
        </p>
        {description ? (
          <p
            style={{
              margin: 0,
              maxWidth: "960px",
              fontSize: "36px",
              lineHeight: 1.35,
              color: "#a3a3a3",
            }}
          >
            {description}
          </p>
        ) : null}
      </div>
    </div>
  );
}
