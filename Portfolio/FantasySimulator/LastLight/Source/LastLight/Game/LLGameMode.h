#pragma once
#include "CoreMinimal.h"
#include "GameFramework/GameModeBase.h"
#include "Game/LLWorld.h"
#include "Rules/LLRun.h"
#include "LLGameMode.generated.h"

class ALLPlayer; class ALLFigure; class UAudioComponent;

enum class ELLStage : uint8 { Menu, Card, Evening, Road, Escort, Dark, Home, End };

struct FLLSay
{
	FString Who, Text, Sound;        // Who 가 비면 지문
	TWeakObjectPtr<AActor> At;
	TFunction<void()> Then;
	bool bUnknown = false;           // 어둠 속 목소리: 이름 대신 방향을 보여 준다
	float Dur = 2, Age = 0;
};

/** 한 판의 진행. 규칙은 FLLRun 에 묻고, 여기서는 시간과 장소만 다룬다. */
UCLASS()
class LASTLIGHT_API ALLGameMode : public AGameModeBase
{
	GENERATED_BODY()
public:
	ALLGameMode();
	virtual void BeginPlay() override;
	virtual void Tick(float Dt) override;
	virtual void EndPlay(const EEndPlayReason::Type Reason) override;

	// 조작
	virtual void Use();
	virtual void RaiseLight();
	virtual void Number(int32 I);
	virtual void Cover() {}
	void ToggleQuit() { bQuitAsk = !bQuitAsk; }
	void Quit();

	// 화면이 읽는 것
	virtual FString Caption() const;
	virtual FString Prompt() const;
	virtual FString Notebook() const;
	virtual FString Choices() const;
	bool IsTalking() const { return Queue.Num() > 0; }
	float Fade = 1;
	FString CardTitle, CardText;
	bool bNotebook = true, bQuitAsk = false;

	// 봇이 읽는 것
	ELLStage Stage = ELLStage::Card;
	FLLStory Story;
	TUniquePtr<FLLRun> Run;
	TMap<FString, TWeakObjectPtr<ALLFigure>> People;
	TArray<TWeakObjectPtr<ALLFigure>> Figures;   // 길 위의 목소리. Run->Voices 와 같은 순서
	TSet<FString> Served;
	TMap<FString, int32> LineAt;
	bool bEncounter = false, bDoubt = false;
	int32 Aimed() const;                          // 지금 바라보는 목소리
	bool CanHand() const;
	float Oil = 1;
	TWeakObjectPtr<ALLPlayer> Player;

protected:
	virtual LLWorld::FLand Land() const { return LLWorld::FLand(); }
	void ShowMenu();
	bool Common(float Dt);      // 암전, 말, 바람, 쓰러짐. 거짓이면 이번 틱은 여기서 끝
	bool SpendOil(float Dt);    // 등 기름. 꺼진 채 오래 있으면 쓰러지고 참
	TFunction<void()> OnRescued;
	virtual void NewRun(int32 Seed);
	void StartEvening();
	void BeginEvening();
	void StartNight();
	void Meet();
	void FinishNight(bool bCollapsed);
	void Blackout();
	void ShowEnd();
	void Say(const FString& Who, const FString& Text, AActor* At, TFunction<void()> Then = nullptr, const FString& Sound = FString(), bool bUnknown = false);
	void Voice(int32 V, const FString& Text, const FString& Sound = FString(), TFunction<void()> Then = nullptr);
	void Begin(FLLSay& S);
	void Hush();
	void StepCloser(int32 V);
	void ClearRoad();
	void Card(const FString& Title, const FString& Text, float Hold, TFunction<void()> Then);
	ALLFigure* Spawn(const FString& Who, FVector At, bool bSteps);
	FString FocusPerson() const;
	bool Near(const FVector& P, float Range) const;
	FString Direction(const AActor* A) const;
	virtual void SaveJournal();

	LLWorld::FBuilt Built;
	TArray<FLLSay> Queue;
	TWeakObjectPtr<UAudioComponent> Talking;
	UPROPERTY() TObjectPtr<UAudioComponent> Wind;
	UPROPERTY() TArray<TObjectPtr<AActor>> Placed;
	UPROPERTY() TArray<TObjectPtr<UObject>> Sounds;
	TFunction<void()> CardThen;
	float OilFull = 270;
	float CardLeft = 0, FadeTo = 0, OilLeft = 0, MeetAt = 0, DarkFor = 0, WalkChat = 0, Wait = 0;
	int32 WalkLine = 0, RescueStep = 0, WarnStep = 0;
	bool bOut = false, bWarm = false;
	double Born = 0;
	FString JournalFile;
	TSharedPtr<class SWidget> Hud;
};
