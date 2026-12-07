// Routes that send files set their own, stricter Content-Security-Policy (a
// sandbox for attachments and the PDF summary, RD-02); the middleware's page
// policy must not replace it.
// D-389 (QA security L-2): the later file routes too: task, ticket, info and
// project files (/api/files/:id), a form's cover picture and a person's photo.
// v1.114.0: a picture inside a long text (/api/rich-images/<token>).
// v1.110.0 (D-645): the PDF behind a WhatsApp overdue message (/api/overdue-file/<token>; v1.110.2: optionally /<file name>, D-647).
export const FILE_ROUTE = /^\/api\/(rich-images\/[A-Za-z0-9_-]{43}|attachments\/\d+|files\/\d+|forms\/[^/]+\/cover|users\/\d+\/photo|requests\/\d+\/summary\.pdf|overdue-file\/[A-Za-z0-9_-]{43}(?:\.pdf|\/[A-Za-z0-9._-]{1,120})?)$/;
