import pytest

from buffed.config import load_config


def test_stray_claude_credentials_are_removed_and_only_named():
    env = {
        "ANTHROPIC_API_KEY": "sk-secret",
        "ANTHROPIC_AUTH_TOKEN": "tok-secret",
        "ANTHROPIC_PROFILE": "work",
        "CLAUDE_CODE_OAUTH_TOKEN": "oauth-secret",
        "CLAUDE_CODE_USE_BEDROCK": "1",
        "CLAUDE_CONFIG_DIR": "/claude",
        "PATH": "/bin",
    }
    config = load_config(env)
    assert env == {"PATH": "/bin"}
    assert config.auth_mode == "subscription" and config.api_key is None
    assert set(config.ignored_env) == {
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "ANTHROPIC_PROFILE",
        "CLAUDE_CODE_OAUTH_TOKEN",
        "CLAUDE_CODE_USE_BEDROCK",
    }
    assert "secret" not in repr(config)


def test_an_api_key_needs_the_explicit_mode():
    config = load_config({"BUFFED_ANTHROPIC_API_KEY": "sk-secret"})
    assert config.api_key is None
    assert config.ignored_env == ("BUFFED_ANTHROPIC_API_KEY",)

    env = {"BUFFED_CLAUDE_AUTH": "api_key", "BUFFED_ANTHROPIC_API_KEY": "sk-secret"}
    config = load_config(env)
    assert config.api_key == "sk-secret"
    assert "BUFFED_ANTHROPIC_API_KEY" not in env
    assert "sk-secret" not in repr(config)


@pytest.mark.parametrize("env", [{"BUFFED_CLAUDE_AUTH": "api_key"}, {"BUFFED_CLAUDE_AUTH": "x"}])
def test_bad_auth_settings_stop_the_app(env):
    with pytest.raises(SystemExit):
        load_config(env)
