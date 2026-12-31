// Nothing is here yet.
export default {
  fetch() {
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler;
