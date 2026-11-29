import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { getVersionCode, requireEnv } from '../scripts/mobile-release/common';
const client = new S3Client({region:'auto', endpoint:requireEnv('MOBILE_RELEASE_R2_ENDPOINT'), forcePathStyle:true, credentials:{accessKeyId:requireEnv('MOBILE_RELEASE_R2_ACCESS_KEY_ID'),secretAccessKey:requireEnv('MOBILE_RELEASE_R2_SECRET_ACCESS_KEY')}});
const response = await client.send(new GetObjectCommand({Bucket:requireEnv('MOBILE_RELEASE_R2_BUCKET'), Key:'mobile-releases/android/latest.json'}));
const latest = JSON.parse(await response.Body!.transformToString());
console.log(JSON.stringify({configuredVersionCode:getVersionCode(),publishedSize:latest.sizeBytes,publishedVersionCode:latest.versionCode, publishedRevision:latest.sourceRevision}));

