#include <CommonCrypto/CommonDigest.h>
#include <dirent.h>
#include <errno.h>
#include <inttypes.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/acl.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <sys/xattr.h>
#include <unistd.h>

#define LIMIT (256 * 1024)

static int same_root(int fd, const char *path, const struct stat *approved) {
    struct stat current;
    if (fstat(fd, &current) || current.st_dev != approved->st_dev ||
        current.st_ino != approved->st_ino) return 0;
    int named = open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_CLOEXEC);
    if (named < 0) return 0;
    int match = !fstat(named, &current) && current.st_dev == approved->st_dev &&
        current.st_ino == approved->st_ino;
    close(named);
    return match;
}

static int no_extended_acl(int fd) {
    acl_t acl = acl_get_fd_np(fd, ACL_TYPE_EXTENDED);
    if (!acl) return errno == ENOENT;
    acl_free(acl);
    return 0;
}

static int same_private_state(int fd, const char *path, const struct stat *approved) {
    struct stat current;
    return !fstat(fd, &current) && current.st_uid == getuid() &&
        (current.st_mode & 0777) == 0700 && same_root(fd, path, approved) && no_extended_acl(fd);
}

static int trusted_state_ancestors(const char *path) {
    if (path[0] != '/') return 0;
    char *prefix = strdup(path);
    if (!prefix) return 0;
    int trusted = 1;
    for (char *separator = strchr(prefix + 1, '/'); separator; separator = strchr(separator + 1, '/')) {
        *separator = '\0';
        int fd = open(prefix, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_CLOEXEC);
        *separator = '/';
        if (fd < 0) {
            trusted = 0;
            break;
        }
        struct stat entry;
        // A sticky parent protects trusted-owned children in a shared temporary directory.
        trusted = !fstat(fd, &entry) && (entry.st_uid == 0 || entry.st_uid == getuid()) &&
            (!(entry.st_mode & (S_IWGRP | S_IWOTH)) || (entry.st_mode & S_ISVTX)) && no_extended_acl(fd);
        close(fd);
        if (!trusted) break;
    }
    free(prefix);
    return trusted;
}

static struct stat directory_identity(const char *device, const char *inode) {
    return (struct stat) {
        .st_dev = (dev_t)strtoull(device, NULL, 10), .st_ino = (ino_t)strtoull(inode, NULL, 10)
    };
}

static int open_private_state(const char *path, const struct stat *approved) {
    int fd = open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_CLOEXEC);
    if (fd < 0 || same_private_state(fd, path, approved)) return fd;
    close(fd);
    return -1;
}

static int staging_name(const char *name) {
    const char prefix[] = ".chatlocal-";
    size_t prefix_len = sizeof(prefix) - 1;
    if (strncmp(name, prefix, prefix_len)) return 0;
    const char *suffix = name + prefix_len;
    return strlen(suffix) == 24 && strspn(suffix, "0123456789abcdef") == 24;
}

static int same_named_stage(int stage, const char *name, int fd) {
    struct stat pinned, named;
    return !fstat(fd, &pinned) && !fstatat(stage, name, &named, AT_SYMLINK_NOFOLLOW) &&
        pinned.st_ino == named.st_ino && pinned.st_dev == named.st_dev && named.st_nlink == 1;
}

static int discard_staged_file(int stage, const char *name, dev_t device, const char *inode) {
    struct stat entry;
    errno = 0;
    uintmax_t expected = strtoumax(inode, NULL, 10);
    if (!staging_name(name) || strspn(inode, "0123456789") != strlen(inode) || errno || !expected) return 1;
    if (fstatat(stage, name, &entry, AT_SYMLINK_NOFOLLOW)) return errno != ENOENT;
    if (entry.st_dev != device || (uintmax_t)entry.st_ino != expected) return 4;
    if (!S_ISREG(entry.st_mode) || (entry.st_mode & 07111) || entry.st_nlink != 1 ||
        entry.st_uid != getuid()) return 1;
    int fd = openat(stage, name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_EXLOCK | O_CLOEXEC);
    if (fd < 0) return 1;
    int result = fstat(fd, &entry) || (uintmax_t)entry.st_ino != expected || entry.st_dev != device ||
        !same_named_stage(stage, name, fd) || unlinkat(stage, name, 0);
    close(fd);
    return result;
}

static ssize_t read_bounded(int fd, unsigned char *buffer) {
    size_t size = 0;
    while (size <= LIMIT) {
        ssize_t count = read(fd, buffer + size, LIMIT + 1 - size);
        if (count == 0) return (ssize_t)size;
        if (count < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        size += (size_t)count;
    }
    return -1;
}

static int sha256_hex(const unsigned char *buffer, size_t size, char hex_digest[65]) {
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    if (!CC_SHA256(buffer, (CC_LONG)size, digest)) return 1;
    const char hex[] = "0123456789abcdef";
    for (size_t i = 0; i < sizeof(digest); i++) {
        hex_digest[i * 2] = hex[digest[i] >> 4];
        hex_digest[i * 2 + 1] = hex[digest[i] & 15];
    }
    hex_digest[64] = '\0';
    return 0;
}

static int same_file_version(const struct stat *a, const struct stat *b) {
    return a->st_dev == b->st_dev && a->st_ino == b->st_ino &&
        a->st_nlink == b->st_nlink && a->st_size == b->st_size &&
        a->st_mtimespec.tv_sec == b->st_mtimespec.tv_sec &&
        a->st_mtimespec.tv_nsec == b->st_mtimespec.tv_nsec &&
        a->st_ctimespec.tv_sec == b->st_ctimespec.tv_sec &&
        a->st_ctimespec.tv_nsec == b->st_ctimespec.tv_nsec;
}

static int plain_file_attributes(int fd) {
    // macOS manages provenance for new files, including the staged inode.
    const char provenance[] = "com.apple.provenance";
    char names[sizeof(provenance)];
    ssize_t length = flistxattr(fd, names, sizeof(names), 0);
    return length == 0 || (length == sizeof(names) && !memcmp(names, provenance, sizeof(names)));
}

static int verify_replacement(int dir, const char *name, dev_t device, const char *expected,
    unsigned char *buffer, struct stat *before) {
    struct stat named, after;
    if (fstatat(dir, name, &named, AT_SYMLINK_NOFOLLOW)) return errno == ENOENT ? 2 : 1;
    if (!S_ISREG(named.st_mode) || named.st_dev != device || named.st_nlink != 1) return 1;
    int fd = openat(dir, name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) return 1;
    int result = 1;
    if (!fstat(fd, before) && same_file_version(&named, before) &&
        before->st_uid == getuid() && (before->st_mode & S_IWUSR) &&
        !(before->st_mode & 07111) && before->st_flags == 0 &&
        no_extended_acl(fd) && plain_file_attributes(fd)) {
        result = 3;
        if (before->st_size <= LIMIT) {
            ssize_t size = read_bounded(fd, buffer);
            char digest[65];
            result = size == before->st_size && !fstat(fd, &after) &&
                same_file_version(before, &after) && !sha256_hex(buffer, (size_t)size, digest) &&
                !strcmp(expected, digest) ? 0 : 2;
        }
    }
    close(fd);
    return result;
}

static int write_all(int fd, const unsigned char *buffer, size_t size) {
    while (size) {
        ssize_t count = write(fd, buffer, size);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) return -1;
        buffer += count;
        size -= (size_t)count;
    }
    return 0;
}

static int send_stage_identity(int fd) {
    struct stat staged;
    unsigned char ready[32];
    if (fstat(fd, &staged)) return 1;
    int length = snprintf((char *)ready, sizeof(ready), "S%ju\n", (uintmax_t)staged.st_ino);
    return length < 1 || (size_t)length >= sizeof(ready) || write_all(STDOUT_FILENO, ready, (size_t)length);
}

static int read_exact(int fd, unsigned char *buffer, size_t size) {
    while (size) {
        ssize_t count = read(fd, buffer, size);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) return 1;
        buffer += count;
        size -= (size_t)count;
    }
    return 0;
}

static int wait_for_confirmation(unsigned char expected) {
    struct pollfd input = { .fd = STDIN_FILENO, .events = POLLIN };
    unsigned char confirmation;
    return poll(&input, 1, 1000) == 1 && (input.revents & POLLIN) &&
        !read_exact(STDIN_FILENO, &confirmation, 1) && confirmation == expected;
}

static int safe_name(const char *name) {
    if (!*name || name[0] == '.' || strlen(name) > 128) return 0;
    // Keep separators and control bytes out of native path components and TSV output.
    for (const unsigned char *p = (const unsigned char *)name; *p; ++p) {
        if (*p < 0x20 || *p == 0x7f || *p == '/' || *p == '\\' || *p == ':') return 0;
    }
    return 1;
}

static int allowed_entry(const struct stat *st, dev_t device) {
    return st->st_dev == device &&
        (S_ISDIR(st->st_mode) || (S_ISREG(st->st_mode) && st->st_nlink == 1));
}

static int print_entry(const char *name, const struct stat *st, int include_birthtime, const char *sha256) {
    int directory = S_ISDIR(st->st_mode);
    if (printf("%s\t%c\t%jd\t%jd", name, directory ? 'd' : 'f',
        (intmax_t)(directory ? 0 : st->st_size), (intmax_t)st->st_mtimespec.tv_sec) < 0) return 1;
    if (include_birthtime && printf("\t%jd", (intmax_t)st->st_birthtimespec.tv_sec) < 0) return 1;
    if (sha256 && printf("\t%s", sha256) < 0) return 1;
    return putchar('\n') == EOF;
}

static int list_entries(int dir, dev_t device) {
    int copy = dup(dir);
    if (copy < 0) return 1;
    DIR *entries = fdopendir(copy);
    if (!entries) {
        close(copy);
        return 1;
    }
    int result = 0;
    size_t scanned = 0;
    while (1) {
        errno = 0;
        struct dirent *entry = readdir(entries);
        if (!entry) {
            result = errno != 0;
            break;
        }
        if (++scanned > 1024) {
            result = 3;
            break;
        }
        if (!safe_name(entry->d_name)) continue;
        struct stat st;
        if (!fstatat(dir, entry->d_name, &st, AT_SYMLINK_NOFOLLOW) &&
            allowed_entry(&st, device) && print_entry(entry->d_name, &st, 0, NULL)) {
            result = 1;
            break;
        }
    }
    closedir(entries);
    return result;
}

static int open_directory(int root, const char *path, dev_t device) {
    if (!*path) return dup(root);
    char *part, *rest = strdup(path), *storage = rest;
    if (!storage) return -1;
    int directory = dup(root);
    while (directory >= 0 && (part = strsep(&rest, "/"))) {
        int child = safe_name(part) ?
            openat(directory, part, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
        close(directory);
        struct stat st;
        if (child >= 0 && (fstat(child, &st) || st.st_dev != device)) {
            close(child);
            child = -1;
        }
        directory = child;
    }
    free(storage);
    return directory;
}

static int same_directory(int root, const char *path, dev_t device, int directory) {
    int reopened = open_directory(root, path, device);
    if (reopened < 0) return 0;
    struct stat before, after;
    int match = !fstat(directory, &before) && !fstat(reopened, &after) &&
        before.st_dev == after.st_dev && before.st_ino == after.st_ino;
    close(reopened);
    return match;
}

static int supervise_command(const char *command) {
    struct pollfd control = { .fd = STDIN_FILENO, .events = POLLIN };
    if (poll(&control, 1, 0) != 0 || signal(SIGCHLD, SIG_DFL) == SIG_ERR) return 125;
    pid_t child = fork();
    if (child < 0) return 125;
    if (child == 0) {
        char *const arguments[] = { "sh", "-c", (char *)command, "chatlocal", NULL };
        char *const environment[] = { "PATH=/usr/bin:/bin:/usr/sbin:/sbin", "LANG=en_US.UTF-8", NULL };
        int input = open("/dev/null", O_RDONLY | O_CLOEXEC);
        if (input < 0 || setpgid(0, 0) || dup2(input, STDIN_FILENO) < 0) _exit(125);
        close(input);
        execve("/bin/sh", arguments, environment);
        _exit(125);
    }
    int tracked = !setpgid(child, child) || errno == EACCES;
    while (tracked) {
        siginfo_t event = {0};
        if (waitid(P_PID, child, &event, WEXITED | WNOHANG | WNOWAIT)) {
            if (errno == ECHILD) return 125;
            if (errno != EINTR) break;
        }
        if (event.si_pid == child || poll(&control, 1, 25) != 0) break;
    }
    // Keep the leader unreaped until group cleanup so its PID cannot be reused.
    if (tracked) (void)kill(-child, SIGKILL);
    else (void)kill(child, SIGKILL);
    int status;
    pid_t settled;
    do { settled = waitpid(child, &status, 0); } while (settled < 0 && errno == EINTR);
    if (settled != child || !tracked) return 125;
    return WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
}

int main(int argc, char **argv) {
    if (argc == 7 && !strcmp(argv[1], "discard")) {
        struct stat approved = directory_identity(argv[3], argv[4]);
        int stage = open_private_state(argv[2], &approved);
        return stage < 0 ? 1 : discard_staged_file(stage, argv[5], approved.st_dev, argv[6]);
    }
    if (argc == 5 && !strcmp(argv[1], "check-state")) {
        if (!trusted_state_ancestors(argv[2])) return 1;
        struct stat approved = directory_identity(argv[3], argv[4]);
        int state = open_private_state(argv[2], &approved);
        if (state < 0) return 1;
        close(state);
        return 0;
    }
    if (argc < 9 || argc > 12) return 1;
    const char *action = argv[1], *root = argv[2], *name = argv[8];
    int list = !strcmp(action, "list");
    int create = !strcmp(action, "create");
    int replace = !strcmp(action, "replace");
    if (argc != (replace ? 12 : create ? 11 : 9)) return 1;
    int info = !strcmp(action, "info");
    int root_info = info && !strcmp(name, ".");
    int execute = !strcmp(action, "execute");
    if (strlen(name) > (execute ? 8192 : 512)) return 1;
    const char *relative_path = name;
    const char *staging = argv[5];
    struct stat staging_identity = directory_identity(argv[6], argv[7]);
    int stage = open_private_state(staging, &staging_identity);
    if (stage < 0) return 1;
    struct stat approved = directory_identity(argv[3], argv[4]);
    int rootfd = open(root, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_CLOEXEC);
    if (rootfd < 0 || !same_root(rootfd, root, &approved)) return 1;
    if (execute) {
        if (getuid() == 0 || getuid() != geteuid() || getgid() != getegid() ||
            fchdir(rootfd) || !same_root(rootfd, root, &approved) ||
            !same_private_state(stage, staging, &staging_identity)) return 1;
        return supervise_command(name);
    }
    char parent_path[513] = "";
    if (!list && !root_info) {
        const char *slash = strrchr(name, '/');
        if (slash) {
            if (slash == name) return 1;
            memcpy(parent_path, name, (size_t)(slash - name));
            name = slash + 1;
        }
        if (!safe_name(name)) return 1;
    }
    int dir = open_directory(rootfd, list ? name : parent_path, approved.st_dev);
    if (dir < 0) return 1;
    if (list) {
        int result = list_entries(dir, approved.st_dev);
        return same_root(rootfd, root, &approved) &&
            same_directory(rootfd, name, approved.st_dev, dir) &&
            same_private_state(stage, staging, &staging_identity) ? result : 1;
    }
    if (info) {
        struct stat entry;
        int status = root_info ? fstat(dir, &entry) : fstatat(dir, name, &entry, AT_SYMLINK_NOFOLLOW);
        if (status ||
            !allowed_entry(&entry, approved.st_dev) || !same_root(rootfd, root, &approved) ||
            !same_directory(rootfd, parent_path, approved.st_dev, dir) ||
            !same_private_state(stage, staging, &staging_identity)) return 1;
        return print_entry(name, &entry, 1, NULL);
    }
    unsigned char buffer[LIMIT + 1];
    int fingerprint = !strcmp(action, "fingerprint");
    if (fingerprint || !strcmp(action, "read")) {
        struct stat listed, before, after;
        if (fstatat(dir, name, &listed, AT_SYMLINK_NOFOLLOW) ||
            !S_ISREG(listed.st_mode) || !allowed_entry(&listed, approved.st_dev)) return 1;
        int fd = openat(dir, name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
        if (fd < 0 || fstat(fd, &before) || !S_ISREG(before.st_mode) ||
            before.st_ino != listed.st_ino || before.st_dev != listed.st_dev || before.st_nlink != 1) return 1;
        if (before.st_size > LIMIT) {
            return !fstatat(dir, name, &listed, AT_SYMLINK_NOFOLLOW) &&
                listed.st_ino == before.st_ino && listed.st_dev == before.st_dev &&
                listed.st_nlink == 1 && listed.st_size > LIMIT && same_root(rootfd, root, &approved) &&
                same_directory(rootfd, parent_path, approved.st_dev, dir) &&
                same_private_state(stage, staging, &staging_identity) ? 3 : 1;
        }
        ssize_t size = read_bounded(fd, buffer);
        if (size < 0 || fstat(fd, &after) || after.st_nlink != 1 ||
            before.st_size != after.st_size || size != after.st_size ||
            before.st_mtimespec.tv_sec != after.st_mtimespec.tv_sec ||
            before.st_mtimespec.tv_nsec != after.st_mtimespec.tv_nsec ||
            before.st_ctimespec.tv_sec != after.st_ctimespec.tv_sec ||
            before.st_ctimespec.tv_nsec != after.st_ctimespec.tv_nsec ||
            fstatat(dir, name, &listed, AT_SYMLINK_NOFOLLOW) ||
            after.st_ino != listed.st_ino || after.st_dev != listed.st_dev || listed.st_nlink != 1 ||
            !same_root(rootfd, root, &approved) ||
            !same_directory(rootfd, parent_path, approved.st_dev, dir) ||
            !same_private_state(stage, staging, &staging_identity)) return 1;
        if (!fingerprint) return write_all(STDOUT_FILENO, buffer, (size_t)size) != 0;
        char sha256[65];
        if (sha256_hex(buffer, (size_t)size, sha256)) return 1;
        return print_entry(name, &after, 1, sha256);
    }
    if ((!create && !replace) || staging_identity.st_dev != approved.st_dev) return 1;
    if (replace && (strlen(argv[11]) != 64 || strspn(argv[11], "0123456789abcdef") != 64)) return 1;
    char *end;
    unsigned long size = strtoul(argv[9], &end, 10);
    if (end == argv[9] || *end || size > LIMIT || read_exact(STDIN_FILENO, buffer, size)) return 1;
    if (signal(SIGPIPE, SIG_IGN) == SIG_ERR) return 1;
    const char *temp = argv[10];
    if (!staging_name(temp)) return 1;
    int fd = openat(stage, temp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_NONBLOCK | O_EXLOCK | O_CLOEXEC, 0600);
    if (fd < 0) return 1;
    // Wait for the recovery record before writing bytes, then get separate permission to publish.
    int success = !send_stage_identity(fd) && wait_for_confirmation('J') &&
        same_named_stage(stage, temp, fd) && same_private_state(stage, staging, &staging_identity) &&
        !write_all(fd, buffer, size) && !fsync(fd) && !flock(rootfd, LOCK_EX) &&
        !write_all(STDOUT_FILENO, (const unsigned char *)"R\n", 2) && wait_for_confirmation('C');
    int result = 1;
    struct stat previous, named;
    if (success && replace) {
        result = verify_replacement(dir, name, approved.st_dev, argv[11], buffer, &previous);
        success = result == 0;
        if (success) {
            result = 1;
            success = !fchown(fd, (uid_t)-1, previous.st_gid) && !fchmod(fd, previous.st_mode & 0666);
        }
    }
    success = success && same_named_stage(stage, temp, fd) &&
        same_private_state(stage, staging, &staging_identity) && same_root(rootfd, root, &approved) &&
        same_directory(rootfd, parent_path, approved.st_dev, dir);
    if (success && replace && (fstatat(dir, name, &named, AT_SYMLINK_NOFOLLOW) ||
        !same_file_version(&previous, &named))) {
        success = 0;
        result = 2;
    }
    if (success) {
        unsigned int flags = RENAME_NOFOLLOW_ANY | (create ? RENAME_EXCL : 0);
        if (!renameatx_np(stage, temp, rootfd, relative_path, flags)) {
            int confirmed = !fsync(dir) && !fsync(stage) && !fcntl(fd, F_FULLFSYNC);
            close(fd);
            return confirmed ? 0 : 5; // Published, but durability was not confirmed.
        }
        if (errno == EEXIST) result = 2;
    }
    if (same_named_stage(stage, temp, fd)) unlinkat(stage, temp, 0);
    close(fd);
    return result;
}
