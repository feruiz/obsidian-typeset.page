import { requestUrl } from "obsidian";

export interface DriveItemRef {
  driveId: string;
  itemId: string;
}

function encodeSharingUrl(url: string): string {
  // btoa only handles Latin-1; encode to UTF-8 bytes first to support
  // SharePoint URLs with Unicode path segments (accented chars, CJK, etc.)
  const utf8 = unescape(encodeURIComponent("u!" + url));
  return btoa(utf8)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "");
}

export async function resolveSharingUrl(
  sharingUrl: string,
  accessToken: string
): Promise<DriveItemRef> {
  const encoded = encodeSharingUrl(sharingUrl);
  const response = await requestUrl({
    url: `https://graph.microsoft.com/v1.0/shares/${encoded}/driveItem`,
    method: "GET",
    headers: { Authorization: `Bearer ${accessToken}` },
    throw: false,
  });

  if (response.status !== 200) {
    throw new Error(`Could not resolve OneDrive URL (${response.status})`);
  }

  const item = response.json;
  const driveId =
    (item.parentReference?.driveId as string | undefined) ||
    (item.remoteItem?.parentReference?.driveId as string | undefined);
  const itemId = item.id as string | undefined;

  if (!driveId || !itemId) {
    throw new Error("Unexpected OneDrive response: missing driveId or itemId");
  }

  return { driveId, itemId };
}

export async function uploadDocx(
  ref: DriveItemRef,
  docxBytes: ArrayBuffer,
  accessToken: string
): Promise<string> {
  const response = await requestUrl({
    url: `https://graph.microsoft.com/v1.0/drives/${ref.driveId}/items/${ref.itemId}/content`,
    method: "PUT",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type":
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    },
    body: docxBytes,
    throw: false,
  });

  if (response.status !== 200 && response.status !== 201) {
    throw new Error(`OneDrive upload failed (${response.status})`);
  }

  return (response.json?.webUrl as string) || "";
}
