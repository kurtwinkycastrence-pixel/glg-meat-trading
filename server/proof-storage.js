import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export function createProofStorage(env = process.env) {
    const accountId = env.R2_ACCOUNT_ID;
    const accessKeyId = env.R2_ACCESS_KEY_ID;
    const secretAccessKey = env.R2_SECRET_ACCESS_KEY;
    const bucket = env.R2_BUCKET_NAME;
    const configured = Boolean(accountId && accessKeyId && secretAccessKey && bucket);
    const client = configured
        ? new S3Client({
            region: "auto",
            endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
            forcePathStyle: true,
            credentials: { accessKeyId, secretAccessKey }
        })
        : null;

    function requireConfiguration() {
        if (!client) {
            throw new Error("Payment proof storage is unavailable. Configure the Cloudflare R2 environment variables.");
        }
    }

    return {
        isConfigured: configured,
        async put(key, body, contentType) {
            requireConfiguration();
            await client.send(new PutObjectCommand({
                Bucket: bucket,
                Key: key,
                Body: body,
                ContentType: contentType
            }));
        },
        async createDownloadUrl(key) {
            requireConfiguration();
            return getSignedUrl(client, new GetObjectCommand({
                Bucket: bucket,
                Key: key,
                ResponseContentDisposition: 'attachment; filename="payment-proof"'
            }), { expiresIn: 120 });
        },
        async delete(key) {
            requireConfiguration();
            await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
        }
    };
}
