package cn.minims.minidocs.config.bootstrap;

import org.springframework.context.ApplicationContextInitializer;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.core.env.Environment;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;

/**
 * 在容器启动前创建 VAULT_HOME 及其子目录（vaults / logs）。
 * SQLite 数据源不会自动创建缺失的父目录，因此需要提前准备。
 */
public class VaultDirInitializer implements ApplicationContextInitializer<ConfigurableApplicationContext> {

    @Override
    public void initialize(ConfigurableApplicationContext applicationContext) {
        Environment env = applicationContext.getEnvironment();
        String home = env.getProperty("minidocs.vault-home", "./data");
        Path root = Paths.get(home).toAbsolutePath().normalize();
        try {
            Files.createDirectories(root.resolve("vaults"));
            Files.createDirectories(root.resolve("logs"));
            // 封面等平台元数据不放在 vaults 下，启动时先把目录准备好
            Files.createDirectories(root.resolve("platform").resolve("covers"));
            // 备份包同样独立于 vaults 之外
            Files.createDirectories(root.resolve("backups"));
            // 回收站：软删除的知识库目录暂存在这里
            Files.createDirectories(root.resolve("trash"));
        } catch (IOException e) {
            throw new UncheckedIOException("无法创建应用数据目录：" + root, e);
        }
    }
}
