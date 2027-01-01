# تطبيق أندرويد (Ordine)

Trusted Web Activity: التطبيق يعرض `https://ordinesales.xyz` بمحرك المتصفح كامل الشاشة. أي نشر للموقع يصل للتطبيق فوراً؛ لا تُرفع نسخة جديدة على Play إلا عند تغيير هذا المجلد أو عند رفع Google لمستوى API المطلوب.

## البناء
الأدوات في `D:\android-tools` (JDK 17، Gradle 8.13، Android SDK). من Git Bash داخل هذا المجلد:

```bash
export JAVA_HOME="D:/android-tools/jdk/$(ls /d/android-tools/jdk)"
export ANDROID_HOME=D:/android-tools/sdk GRADLE_USER_HOME=D:/android-tools/gradle-home
export ORDINE_KEYSTORE_PROPS="D:/my code/ordine-android-signing/keystore.properties"
/d/android-tools/gradle/gradle-8.13/bin/gradle assembleRelease bundleRelease
```

- APK للتجربة: `app/build/outputs/apk/release/app-release.apk`
- AAB للرفع على Play: `app/build/outputs/bundle/release/app-release.aab`

## قواعد
- `versionCode` يزيد مع كل رفع.
- `applicationId` لا يتغيّر بعد أول رفع.
- مفتاح التوقيع خارج المستودع في `D:\my code\ordine-android-signing` ويجب الاحتفاظ بنسخة احتياطية منه.
- بعد أول رفع: تُضاف بصمة «App signing key» من Play Console إلى `ANDROID_CERT_SHA256` في `server/index.js`، وإلا ظهر شريط عنوان المتصفح في النسخة المنزّلة من المتجر.
- الدومين `ordinesales.xyz` يجب أن يبقى مجدّداً: انتهاؤه يوقف التطبيق.
